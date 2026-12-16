import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { isNullOrUndefined } from '@sindresorhus/is';
import { ExecaError, execa } from 'execa';
import { join, split } from 'shlex';
import { instrument } from '../../instrumentation/index.ts';
import { logger } from '../../logger/index.ts';
import { getEnv } from '../env.ts';
import { sanitize } from '../sanitize.ts';
import type { ExecErrorData } from './exec-error.ts';
import { ExecError } from './exec-error.ts';
import type {
  CommandWithOptions,
  DataListener,
  ExecResult,
  OutputWriter,
  RawExecOptions,
} from './types.ts';
import { asRawCommand, isCommandWithOptions } from './utils.ts';

// https://man7.org/linux/man-pages/man7/signal.7.html#NAME
// Non TERM/CORE signals
// The following is step 3. in https://github.com/renovatebot/renovate/issues/16197#issuecomment-1171423890
const NONTERM = [
  'SIGCHLD',
  'SIGCLD',
  'SIGCONT',
  'SIGSTOP',
  'SIGTSTP',
  'SIGTTIN',
  'SIGTTOU',
  'SIGURG',
  'SIGWINCH',
];

// Grace period to wait for Execa's result after exit in case a surviving child
// still holds stdout/stderr open, followed by a brief window after destroying
// those streams so Execa can settle with timeout metadata.
const EXEC_RESULT_TIMEOUT_MS = 1000;
const EXEC_POST_CLEANUP_TIMEOUT_MS = 100;
const encoding = 'utf8';

function stringify(list: Buffer[], writer: OutputWriter | undefined): string {
  return writer?.toString() ?? Buffer.concat(list).toString(encoding);
}

function initStreamListeners(
  cp: ChildProcess,
  opts: RawExecOptions & { maxBuffer: number },
): [Buffer[], Buffer[]] {
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let stdoutLen = 0;
  let stderrLen = 0;

  registerDataListeners(cp.stdout, opts.outputListeners?.stdout);
  registerDataListeners(cp.stderr, opts.outputListeners?.stderr);

  cp.stdout?.on('data', (chunk: Buffer) => {
    // process.stdout.write(data.toString());
    if (opts.outputWriters?.stdout) {
      opts.outputWriters.stdout.write(chunk);
      return;
    }

    const len = Buffer.byteLength(chunk, encoding);
    stdoutLen += len;
    if (stdoutLen > opts.maxBuffer) {
      cp.emit('error', new Error('stdout maxBuffer exceeded'));
    } else {
      stdout.push(chunk);
    }
  });

  cp.stderr?.on('data', (chunk: Buffer) => {
    // process.stderr.write(data.toString());
    if (opts.outputWriters?.stderr) {
      opts.outputWriters.stderr.write(chunk);
      return;
    }

    const len = Buffer.byteLength(chunk, encoding);
    stderrLen += len;
    if (stderrLen > opts.maxBuffer) {
      cp.emit('error', new Error('stderr maxBuffer exceeded'));
    } else {
      stderr.push(chunk);
    }
  });
  return [stdout, stderr];
}

function registerDataListeners(
  readable: Readable | null,
  dataListeners: DataListener[] | undefined,
): void {
  if (isNullOrUndefined(readable) || isNullOrUndefined(dataListeners)) {
    return;
  }

  for (const listener of dataListeners) {
    readable.on('data', listener);
  }
}

export function exec(
  commandArgument: string | CommandWithOptions,
  opts: RawExecOptions,
): Promise<ExecResult> {
  let theCmd = commandArgument;
  let ignoreFailure = false;
  if (isCommandWithOptions(commandArgument)) {
    theCmd = join(commandArgument.command);
    if (commandArgument.ignoreFailure !== undefined) {
      ignoreFailure = commandArgument.ignoreFailure;
    }
  }

  return new Promise((resolve, reject) => {
    let cmd = asRawCommand(theCmd);
    let args: string[] = [];
    const maxBuffer = opts.maxBuffer ?? 10 * 1024 * 1024; // Set default max buffer size to 10MB

    // don't use shell by default, as it leads to potential security issues
    let shell = opts.shell ?? false;
    if (
      isCommandWithOptions(commandArgument) &&
      commandArgument.shell !== undefined
    ) {
      shell = commandArgument.shell;
    }

    // if we're not in shell mode, we need to provide the command and arguments
    if (shell === false) {
      const parts = split(cmd);
      // v8 ignore else -- TODO: add test #40625
      if (parts) {
        cmd = parts[0];
        args = parts.slice(1);
      }
    }

    const { redactOutput, ...execaOptions } = opts;
    const subprocess = execa(cmd, args, {
      ...execaOptions,
      ...(redactOutput && { verbose: 'none' }),
      // force detached on non WIN platforms
      // https://github.com/nodejs/node/issues/21825#issuecomment-611328888
      detached: process.platform !== 'win32',
      shell,
      extendEnv: false,
      // Suppress execa's internal promise rejection (e.g., from timeout).
      // We handle all exit scenarios via 'exit' and 'error' event listeners below,
      // so the promise rejection would otherwise surface as an unhandledRejection.
      // TODO: Refactor to await execa result (#45650)
      reject: false,
    });
    const cp = subprocess.nodeChildProcess;

    // handle streams
    const [stdout, stderr] = initStreamListeners(cp, {
      ...opts,
      maxBuffer,
    });
    let settled = false;

    // handle process events
    void cp.on('error', (error) => {
      if (settled) {
        return;
      }
      settled = true;
      kill(cp, 'SIGTERM');
      // rethrowing, use originally emitted error message
      reject(new ExecError(error.message, rejectInfo(), error));
    });

    void cp.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (signal && NONTERM.includes(signal)) {
        return;
      }
      if (settled) {
        return;
      }
      settled = true;
      if (signal) {
        kill(cp, signal);
      }
      void settleAfterExit(code, signal).catch(reject);
    });

    async function settleAfterExit(
      code: number | null,
      signal: NodeJS.Signals | null,
    ): Promise<void> {
      let result = await waitForSubprocessResult(
        subprocess,
        EXEC_RESULT_TIMEOUT_MS,
      );
      if (result === undefined) {
        cleanupChildProcess(cp);
        result = await waitForSubprocessResult(
          subprocess,
          EXEC_POST_CLEANUP_TIMEOUT_MS,
        );
      }
      if (result === undefined) {
        logger.debug(
          { command: cp.spawnargs.join(' ') },
          'Timed out waiting for command result after exit',
        );
      }

      if (result instanceof ExecaError && result.timedOut) {
        reject(
          new ExecError(
            result.shortMessage,
            {
              ...rejectInfo(),
              signal: signal ?? undefined,
              exitCode: code ?? undefined,
              timedOut: true,
            },
            redactOutput ? undefined : result,
          ),
        );
        return;
      }

      if (signal) {
        reject(
          new ExecError(
            `Command failed: ${cp.spawnargs.join(' ')}\nInterrupted by ${signal}`,
            {
              ...rejectInfo(),
              signal,
            },
          ),
        );
        return;
      }
      if (code !== 0) {
        if (ignoreFailure === undefined || ignoreFailure === false) {
          const message = redactOutput
            ? `Command failed: ${cp.spawnargs.join(' ')}`
            : `Command failed: ${cp.spawnargs.join(' ')}\n${stringify(stderr, opts.outputWriters?.stderr)}`;
          reject(
            new ExecError(message, {
              ...rejectInfo(),
              exitCode: code ?? undefined,
            }),
          );
          return;
        }

        const ignoredStdout = stringify(stdout, opts.outputWriters?.stdout);
        const ignoredStderr = stringify(stderr, opts.outputWriters?.stderr);
        const outputFields = redactOutput
          ? {
              stdoutBytes: Buffer.byteLength(ignoredStdout),
              stderrBytes: Buffer.byteLength(ignoredStderr),
            }
          : { stdout: ignoredStdout, stderr: ignoredStderr };
        logger.once.debug(
          {
            command: cp.spawnargs.join(' '),
            ...outputFields,
            exitCode: code ?? undefined,
          },
          `Ignoring failure to execute comamnd \`${cp.spawnargs.join(' ')}\`, as ignoreFailure=true is set`,
        );

        resolve({
          stderr: ignoredStderr,
          stdout: ignoredStdout,
          exitCode: code ?? undefined,
        });
        return;
      }
      resolve({
        stderr: stringify(stderr, opts.outputWriters?.stderr),
        stdout: stringify(stdout, opts.outputWriters?.stdout),
      });
    }

    function rejectInfo(): ExecErrorData {
      const {
        input: _input,
        redactOutput: _redactOutput,
        outputWriters,
        ...safeOptions
      } = opts;
      const cmd = cp.spawnargs.join(' ');
      if (redactOutput) {
        // Stream options and output writers can buffer the output, so keep only scalar options.
        const { cwd, env, maxBuffer, shell, timeout } = safeOptions;
        return {
          cmd,
          options: Object.fromEntries(
            Object.entries({ cwd, env, maxBuffer, shell, timeout }).filter(
              ([, value]) => value !== undefined,
            ),
          ),
          stdout: '',
          stderr: '',
        };
      }
      return {
        cmd,
        options: { ...safeOptions, ...(outputWriters && { outputWriters }) },
        stdout: stringify(stdout, outputWriters?.stdout),
        stderr: stringify(stderr, outputWriters?.stderr),
      };
    }
  });
}

async function waitForSubprocessResult(
  subprocess: Promise<unknown>,
  timeoutMs: number,
): Promise<unknown> {
  let resultTimer: NodeJS.Timeout | undefined;
  const resultTimeout = new Promise<undefined>((resolve) => {
    resultTimer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([subprocess, resultTimeout]);
  } finally {
    clearTimeout(resultTimer);
  }
}

function cleanupChildProcess(cp: ChildProcess): void {
  // destroying stdio is needed for unref to work
  // https://nodejs.org/api/child_process.html#subprocessunref
  // https://github.com/nodejs/node/blob/4d5ff25a813fd18939c9f76b17e36291e3ea15c3/lib/child_process.js#L412-L426
  cp.stderr?.destroy();
  cp.stdout?.destroy();
  cp.unref();
}

function kill(cp: ChildProcess, signal: NodeJS.Signals): boolean {
  try {
    if (cp.pid && getEnv().RENOVATE_X_EXEC_GPID_HANDLE) {
      /**
       * If `pid` is negative, but not `-1`, signal shall be sent to all processes
       * (excluding an unspecified set of system processes),
       * whose process group ID (pgid) is equal to the absolute value of pid,
       * and for which the process has permission to send a signal.
       */
      return process.kill(-cp.pid, signal);
    }
    cleanupChildProcess(cp);
    return cp.kill(signal);
  } catch {
    // cp is a single node tree, therefore -pid is invalid as there is no such pgid,
    return false;
  }
}

export function rawExec(
  cmd: string | CommandWithOptions,
  opts: RawExecOptions,
): Promise<ExecResult> {
  return instrument(`rawExec: ${sanitize(asRawCommand(cmd))}`, () =>
    exec(cmd, opts),
  );
}
