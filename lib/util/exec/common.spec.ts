import type { SendHandle, Serializable } from 'node:child_process';
import { PassThrough, Readable } from 'node:stream';
import { ExecaError, execa as _execa } from 'execa';
import { logger, partial } from '~test/util.ts';
import * as _instrumentation from '../../instrumentation/index.ts';
import { regEx } from '../regex.ts';
import {
  addSecretForSanitizing,
  clearGlobalSanitizedSecretsList,
  clearRepoSanitizedSecretsList,
} from '../sanitize.ts';
import { exec, rawExec } from './common.ts';
import { ExecError } from './exec-error.ts';
import type { OutputWriter, RawExecOptions } from './types.ts';

vi.mock('../../instrumentation/index.ts');
vi.mock('node:child_process');
vi.mock('execa', async (importOriginal) => ({
  ...(await importOriginal<typeof import('execa')>()),
  execa: vi.fn(),
}));
vi.unmock('./common.ts');

const instrument = vi.spyOn(_instrumentation, 'instrument');
const execa = vi.mocked(_execa);

type MessageListener = (message: Serializable, sendHandle: SendHandle) => void;
type NoArgListener = () => void;
type EndListener = (code: number | null, signal: NodeJS.Signals | null) => void;
type ErrorListener = (err: Error) => void;

type Listener = MessageListener | NoArgListener | EndListener | ErrorListener;

interface Events {
  close?: EndListener;
  disconnect?: NoArgListener;
  error?: ErrorListener;
  exit?: EndListener;
  message?: MessageListener;
  spawn?: NoArgListener;
}

interface StubArgs {
  cmd: string;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  error?: Error;
  stdout?: string;
  stderr?: string;
  timeout?: number;
  resolvedResult?: unknown;
  subprocessResult?: Promise<unknown>;
  pid?: number;
}

function getReadable(
  data: string | undefined,
  encoding: BufferEncoding,
): Readable {
  const readable = new Readable();
  readable._read = (_size: number): void => {
    /*do nothing*/
  };

  readable.destroy = (_error?: Error): Readable => {
    return readable;
  };

  if (data !== undefined) {
    readable.push(data, encoding);
    readable.push(null);
  }

  return readable;
}

// TODO: fix types, jest is using wrong overload (#22198)
function getSpawnStub(args: StubArgs): any {
  const {
    cmd,
    error,
    exitCode,
    exitSignal,
    stdout,
    stderr,
    timeout,
    resolvedResult = { timedOut: false },
    subprocessResult,
    pid = 31415,
  } = args;
  const listeners: Events = {};
  let resolveResult!: (result: unknown) => void;
  const resultPromise = new Promise<unknown>((resolve) => {
    resolveResult = resolve;
  });
  const subprocess = subprocessResult ?? resultPromise;

  // init listeners
  function on(name: string, cb: Listener) {
    const event = name as keyof Events;
    if (listeners[event]) {
      return;
    }
    switch (event) {
      case 'exit':
        listeners.exit = cb as EndListener;
        break;
      case 'error':
        listeners.error = cb as ErrorListener;
        break;
      default:
        break;
    }
  }

  // init readable streams
  const stdoutStream = getReadable(stdout, 'utf8');
  const stderrStream = getReadable(stderr, 'utf8');

  // define class methods
  function emit(name: string, ...arg: (string | number | Error)[]): boolean {
    const event = name as keyof Events;

    switch (event) {
      case 'error':
        listeners.error?.(arg[0] as Error);
        break;
      case 'exit':
        listeners.exit?.(arg[0] as number, arg[1] as NodeJS.Signals);
        break;
      default:
        break;
    }

    return !!listeners[event];
  }

  function unref(): void {
    /* do nothing*/
  }

  function kill(_signal?: number | NodeJS.Signals): boolean {
    /* do nothing*/
    return true;
  }

  // queue events and wait for event loop to clear
  setTimeout(() => {
    if (error) {
      listeners.error?.(error);
    }
    if (exitSignal !== 'SIGSTOP') {
      resolveResult(resolvedResult);
    }
    listeners.exit?.(exitCode, exitSignal);
  }, 0);

  if (timeout) {
    setTimeout(() => {
      const timeoutError = Object.assign(new ExecaError(), {
        shortMessage: `Command timed out after ${timeout} milliseconds: ${cmd}`,
        signal: 'SIGTERM',
        timedOut: true,
      });
      resolveResult(timeoutError);
      listeners.exit?.(null, 'SIGTERM');
    }, timeout);
  }

  void Object.assign(subprocess, {
    nodeChildProcess: {
      on,
      spawnargs: cmd.split(regEx(/\s+/)),
      stdout: stdoutStream,
      stderr: stderrStream,
      emit,
      unref,
      kill,
      pid,
    },
    pid,
  });
  return subprocess;
}

function stringify(list: Buffer[]): string {
  return Buffer.concat(list).toString('utf8');
}

describe('util/exec/common', () => {
  const cmd = 'ls -l';
  const stdout = 'out message';
  const stderr = 'err message';

  beforeEach(() => {
    instrument.mockImplementationOnce((_name: string, fn: () => any) => fn());
  });

  describe('exec', () => {
    it('command exits with code 0', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(cmd, partial<RawExecOptions>({ shell: 'bin/bash' })),
      ).resolves.toEqual({
        stderr,
        stdout,
      });
    });

    // GHSA-8wc6-vgrq-x6cf
    it('never extends the process environment', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(cmd, partial<RawExecOptions>({ reject: true }));

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ extendEnv: false, reject: false }),
      );
    });

    it('throws if an error occurs, when using CommandWithOptions', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          { command: ['ls', '-l'] },
          partial<RawExecOptions>({ timeout: 5 }),
        ),
      ).rejects.toThrow(
        new ExecError(`Command failed: ls -l\nerr message`, {
          cmd: 'ls -l',
          exitCode: 1,
          stdout,
          stderr,
          options: { timeout: 5 },
        }),
      );
    });

    it('throws if an error occurs', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(cmd, partial<RawExecOptions>({ timeout: 5 })),
      ).rejects.toThrow(
        new ExecError(`Command failed: ls -l\nerr message`, {
          cmd: 'ls -l',
          exitCode: 1,
          stdout,
          stderr,
          options: { timeout: 5 },
        }),
      );
    });

    it('throws if an error occurs, and we specify ignoreFailure=false', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          { command: ['ls', '-l'], ignoreFailure: false },
          partial<RawExecOptions>({ timeout: 5 }),
        ),
      ).rejects.toThrow(
        new ExecError(`Command failed: ls -l\nerr message`, {
          cmd: 'ls -l',
          exitCode: 1,
          stdout,
          stderr,
          options: { timeout: 5 },
        }),
      );
    });

    it('does not retain stdin input in command errors', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      const error = await exec(
        cmd,
        partial<RawExecOptions>({ input: 'private manifest', timeout: 5 }),
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ExecError);
      expect(error).toHaveProperty('options', { timeout: 5 });
    });

    it('omits command output from errors when redactOutput is set', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      const error = await exec(
        cmd,
        partial<RawExecOptions>({
          redactOutput: true,
          timeout: 5,
          outputWriters: { stdout: new PassThrough() },
          stdout: ['pipe', new PassThrough()],
          stdio: 'pipe',
        }),
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ExecError);
      expect(error).toMatchObject({
        message: 'Command failed: ls -l',
        stdout: '',
        stderr: '',
        exitCode: 1,
      });
      expect(error).toHaveProperty('options', { timeout: 5 });
    });

    it('does not throw if an error occurs, but we specify ignoreFailure=true', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          { command: ['ls', '-l'], ignoreFailure: true },
          partial<RawExecOptions>({ timeout: 5 }),
        ),
      ).resolves.toEqual({
        stderr,
        stdout,
        exitCode: 1,
      });

      expect(logger.logger.once.debug).toHaveBeenCalledWith(
        { command: 'ls -l', stdout, stderr, exitCode: 1 },
        'Ignoring failure to execute comamnd `ls -l`, as ignoreFailure=true is set',
      );
    });

    it('redacts ignored failure output from logs without discarding it', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          { command: ['ls', '-l'], ignoreFailure: true },
          partial<RawExecOptions>({ redactOutput: true, timeout: 5 }),
        ),
      ).resolves.toEqual({
        stderr,
        stdout,
        exitCode: 1,
      });

      expect(logger.logger.once.debug).toHaveBeenCalledWith(
        {
          command: 'ls -l',
          stdoutBytes: 11,
          stderrBytes: 11,
          exitCode: 1,
        },
        'Ignoring failure to execute comamnd `ls -l`, as ignoreFailure=true is set',
      );
      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ reject: false }),
      );
    });

    it('can specify a shell', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        cmd,
        partial<RawExecOptions>({ encoding: 'utf8', shell: '/bin/zsh' }),
      );

      expect(execa).toHaveBeenCalledWith(
        cmd,
        [],
        expect.objectContaining({ shell: '/bin/zsh' }),
      );
    });

    it('can specify a specific shell with CommandWithOptions', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        { command: ['ls', '-l'], shell: '/bin/zsh' },
        partial<RawExecOptions>({ encoding: 'utf8' }),
      );

      expect(execa).toHaveBeenCalledWith(
        cmd,
        [],
        expect.objectContaining({ shell: '/bin/zsh' }),
      );
    });

    it('can specify shell=true with CommandWithOptions', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        { command: ['ls', '-l'], shell: true },
        partial<RawExecOptions>({ encoding: 'utf8' }),
      );

      expect(execa).toHaveBeenCalledWith(
        cmd,
        [],
        expect.objectContaining({ shell: true }),
      );
    });

    it('can specify a command with spaces, with a shell', async () => {
      const cmd = 'ls "Application Support"';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        cmd,
        partial<RawExecOptions>({ encoding: 'utf8', shell: '/bin/zsh' }),
      );

      expect(execa).toHaveBeenCalledWith(
        cmd,
        [],
        expect.objectContaining({ shell: '/bin/zsh' }),
      );
    });

    it('can specify a command with spaces, with no shell', async () => {
      const cmd = 'ls "Application Support"';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        cmd,
        partial<RawExecOptions>({ encoding: 'utf8', shell: false }),
      );

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['Application Support'],
        expect.objectContaining({ shell: false }),
      );
    });

    it('defaults to shell=false', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(cmd, partial<RawExecOptions>({}));

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ shell: false }),
      );
    });

    it('the command is provided as a string with no arguments when shell is a string', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(cmd, partial<RawExecOptions>({ shell: '/bin/fish' }));

      expect(execa).toHaveBeenCalledWith(
        'ls -l',
        [],
        expect.objectContaining({}),
      );
    });

    it('the command is provided as a string with no arguments when shell=true', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(cmd, partial<RawExecOptions>({ shell: true }));

      expect(execa).toHaveBeenCalledWith(
        'ls -l',
        [],
        expect.objectContaining({}),
      );
    });

    it('the command is split into the command and arguments when shell=false', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(cmd, partial<RawExecOptions>({}));

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ shell: false }),
      );
    });

    it('can specify shell=true', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        cmd,
        partial<RawExecOptions>({ encoding: 'utf8', shell: true }),
      );

      expect(execa).toHaveBeenCalledWith(
        cmd,
        [],
        expect.objectContaining({ shell: true }),
      );
    });

    it('can specify shell=false', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await exec(
        cmd,
        partial<RawExecOptions>({ encoding: 'utf8', shell: false }),
      );

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ shell: false }),
      );
    });

    it('should invoke the output listeners', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      const stdoutListenerBuffer: Buffer[] = [];
      function stdoutListener(chunk: Buffer): void {
        stdoutListenerBuffer.push(chunk);
      }

      const stderrListenerBuffer: Buffer[] = [];
      function stderrListener(chunk: Buffer): void {
        stderrListenerBuffer.push(chunk);
      }

      await expect(
        exec(
          cmd,
          partial<RawExecOptions>({
            shell: 'bin/bash',
            outputListeners: {
              stdout: [stdoutListener],
              stderr: [stderrListener],
            },
          }),
        ),
      ).resolves.toEqual({
        stderr,
        stdout,
      });

      expect(stringify(stdoutListenerBuffer)).toEqual(stdout);
      expect(stringify(stderrListenerBuffer)).toEqual(stderr);
    });

    it('command exits with code 1', async () => {
      const cmd = 'ls -l';
      const stderr = 'err';
      const exitCode = 1;
      const stub = getSpawnStub({ cmd, exitCode, exitSignal: null, stderr });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({
        cmd,
        message: `Command failed: ${cmd}\n${stderr}`,
        exitCode,
        stderr,
      });
    });

    it('process terminated with SIGTERM', async () => {
      const cmd = 'ls -l';
      const exitSignal = 'SIGTERM';
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal,
        resolvedResult: Object.assign(new ExecaError(), { timedOut: false }),
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({
        cmd,
        signal: exitSignal,
        timedOut: undefined,
        message: `Command failed: ${cmd}\nInterrupted by ${exitSignal}`,
      });
    });

    describe('exit result settlement', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      });

      it.each`
        useProcessGroup | exitCode | exitSignal   | ignoreFailure | earlyCleanup | expected
        ${false}        | ${null}  | ${'SIGTERM'} | ${false}      | ${1}         | ${{ error: { signal: 'SIGTERM', timedOut: undefined, message: `Command failed: ${cmd}\nInterrupted by SIGTERM` } }}
        ${true}         | ${null}  | ${'SIGTERM'} | ${false}      | ${0}         | ${{ error: { signal: 'SIGTERM', timedOut: undefined, message: `Command failed: ${cmd}\nInterrupted by SIGTERM` } }}
        ${false}        | ${null}  | ${'SIGKILL'} | ${false}      | ${1}         | ${{ error: { signal: 'SIGKILL', timedOut: undefined } }}
        ${false}        | ${143}   | ${null}      | ${false}      | ${0}         | ${{ error: { exitCode: 143, timedOut: undefined } }}
        ${false}        | ${0}     | ${null}      | ${false}      | ${0}         | ${{ value: { stdout: '', stderr: '' } }}
        ${false}        | ${null}  | ${null}      | ${false}      | ${0}         | ${{ error: { exitCode: undefined, timedOut: undefined } }}
        ${false}        | ${null}  | ${null}      | ${true}       | ${0}         | ${{ value: { stdout: '', stderr: '', exitCode: undefined } }}
      `(
        'bounds a pending result with process group handling=$useProcessGroup, exit code=$exitCode, signal=$exitSignal, ignoreFailure=$ignoreFailure',
        async ({
          useProcessGroup,
          exitCode,
          exitSignal,
          ignoreFailure,
          earlyCleanup,
          expected,
        }) => {
          vi.stubEnv(
            'RENOVATE_X_EXEC_GPID_HANDLE',
            useProcessGroup ? 'true' : undefined,
          );
          const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
          const stub = getSpawnStub({
            cmd,
            exitCode,
            exitSignal,
            subprocessResult: new Promise<never>(() => {
              // Simulate a surviving helper keeping the output pipes open.
            }),
          });
          const stdoutDestroy = vi.spyOn(
            stub.nodeChildProcess.stdout,
            'destroy',
          );
          const stderrDestroy = vi.spyOn(
            stub.nodeChildProcess.stderr,
            'destroy',
          );
          const unref = vi.spyOn(stub.nodeChildProcess, 'unref');
          execa.mockImplementationOnce((_cmd, _opts) => stub);

          try {
            const result = exec(
              { command: ['ls', '-l'], ignoreFailure },
              partial<RawExecOptions>({ timeout: 60000 }),
            );
            const onSettled = vi.fn();
            void result.then(onSettled, onSettled);

            await vi.advanceTimersByTimeAsync(999);

            expect(onSettled).not.toHaveBeenCalled();
            expect(stdoutDestroy).toHaveBeenCalledTimes(earlyCleanup);
            expect(stderrDestroy).toHaveBeenCalledTimes(earlyCleanup);

            await vi.advanceTimersByTimeAsync(1);

            expect(stdoutDestroy).toHaveBeenCalledTimes(earlyCleanup + 1);
            expect(stderrDestroy).toHaveBeenCalledTimes(earlyCleanup + 1);
            expect(unref).toHaveBeenCalledTimes(earlyCleanup + 1);
            expect(onSettled).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(100);

            expect(onSettled).toHaveBeenCalledTimes(1);
            await expect(
              result.then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              ),
            ).resolves.toMatchObject(expected);
            expect(vi.getTimerCount()).toBe(0);
          } finally {
            killSpy.mockRestore();
          }
        },
      );

      it.each`
        useProcessGroup | exitCode | exitSignal
        ${false}        | ${143}   | ${null}
        ${true}         | ${null}  | ${'SIGTERM'}
      `(
        'recovers Execa timeout metadata when stdio cleanup unblocks the result (gpid=$useProcessGroup, code=$exitCode, signal=$exitSignal)',
        async ({ useProcessGroup, exitCode, exitSignal }) => {
          vi.stubEnv(
            'RENOVATE_X_EXEC_GPID_HANDLE',
            useProcessGroup ? 'true' : undefined,
          );
          const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);
          let completeResult!: (result: unknown) => void;
          const delayedResult = new Promise<unknown>((resolve) => {
            completeResult = resolve;
          });
          const stub = getSpawnStub({
            cmd,
            exitCode,
            exitSignal,
            subprocessResult: delayedResult,
          });
          vi.spyOn(stub.nodeChildProcess.stdout, 'destroy').mockImplementation(
            () => {
              completeResult(
                Object.assign(new ExecaError(), {
                  timedOut: true,
                  shortMessage: `Command timed out after 5 milliseconds: ${cmd}`,
                }),
              );
              return stub.nodeChildProcess.stdout;
            },
          );
          execa.mockImplementationOnce((_cmd, _opts) => stub);

          try {
            const result = exec(cmd, partial<RawExecOptions>({ timeout: 5 }));
            const onRejected = vi.fn();
            void result.catch(onRejected);

            await vi.advanceTimersByTimeAsync(1000);

            await expect(result).rejects.toMatchObject({
              cmd,
              timedOut: true,
              message: `Command timed out after 5 milliseconds: ${cmd}`,
            });
            expect(onRejected).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
          } finally {
            killSpy.mockRestore();
          }
        },
      );

      it.each`
        exitCode | exitSignal   | ignoreFailure
        ${null}  | ${'SIGTERM'} | ${false}
        ${null}  | ${'SIGKILL'} | ${false}
        ${143}   | ${null}      | ${false}
        ${0}     | ${null}      | ${false}
        ${143}   | ${null}      | ${true}
        ${0}     | ${null}      | ${true}
      `(
        'preserves Execa timeout metadata after exit code=$exitCode, signal=$exitSignal, ignoreFailure=$ignoreFailure',
        async ({ exitCode, exitSignal, ignoreFailure }) => {
          let completeResult!: (result: unknown) => void;
          const delayedResult = new Promise<unknown>((resolve) => {
            completeResult = resolve;
          });
          const stub = getSpawnStub({
            cmd,
            exitCode,
            exitSignal,
            subprocessResult: delayedResult,
          });
          execa.mockImplementationOnce((_cmd, _opts) => stub);
          const result = exec(
            { command: ['ls', '-l'], ignoreFailure },
            partial<RawExecOptions>({ timeout: 5 }),
          );
          const onRejected = vi.fn();
          void result.catch(onRejected);

          await vi.advanceTimersByTimeAsync(999);

          expect(onRejected).not.toHaveBeenCalled();

          completeResult(
            Object.assign(new ExecaError(), {
              timedOut: true,
              shortMessage: `Command timed out after 5 milliseconds: ${cmd}`,
            }),
          );

          await expect(result).rejects.toMatchObject({
            cmd,
            timedOut: true,
            message: `Command timed out after 5 milliseconds: ${cmd}`,
          });
          expect(onRejected.mock.calls[0][0].signal).toBe(
            exitSignal ?? undefined,
          );
          const expectedExitCode =
            exitCode === null || exitCode === 0 ? undefined : exitCode;
          expect(onRejected.mock.calls[0][0].exitCode).toBe(expectedExitCode);
          expect(onRejected).toHaveBeenCalledTimes(1);
          expect(vi.getTimerCount()).toBe(0);
        },
      );

      it('omits underlying ExecaError and output on timeout when redactOutput is set', async () => {
        const stub = getSpawnStub({
          cmd,
          exitCode: null,
          exitSignal: 'SIGTERM',
          stdout,
          stderr,
          resolvedResult: Object.assign(new ExecaError(), {
            timedOut: true,
            shortMessage: `Command timed out after 5 milliseconds: ${cmd}`,
            stdout,
            stderr,
          }),
        });
        execa.mockImplementationOnce((_cmd, _opts) => stub);

        const result = exec(
          cmd,
          partial<RawExecOptions>({ redactOutput: true, timeout: 5 }),
        ).catch((caught: unknown) => caught);
        await vi.advanceTimersByTimeAsync(0);
        const error = await result;

        expect(error).toBeInstanceOf(ExecError);
        expect(error).toMatchObject({
          cmd,
          signal: 'SIGTERM',
          timedOut: true,
          stdout: '',
          stderr: '',
          message: `Command timed out after 5 milliseconds: ${cmd}`,
          err: undefined,
        });
      });

      it('ignores an Execa result after the grace period', async () => {
        let completeResult!: (result: unknown) => void;
        const delayedResult = new Promise<unknown>((resolve) => {
          completeResult = resolve;
        });
        const stub = getSpawnStub({
          cmd,
          exitCode: null,
          exitSignal: 'SIGTERM',
          subprocessResult: delayedResult,
        });
        execa.mockImplementationOnce((_cmd, _opts) => stub);
        const onRejected = vi.fn();
        const result = exec(cmd, partial<RawExecOptions>({ timeout: 5 }));
        void result.catch(onRejected);

        await vi.advanceTimersByTimeAsync(1100);

        expect(onRejected).toHaveBeenCalledTimes(1);
        await expect(result).rejects.toMatchObject({
          signal: 'SIGTERM',
          timedOut: undefined,
          message: `Command failed: ${cmd}\nInterrupted by SIGTERM`,
        });

        completeResult(Object.assign(new ExecaError(), { timedOut: true }));
        await vi.advanceTimersByTimeAsync(0);

        expect(onRejected).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    it('process terminated with another signal', async () => {
      const cmd = 'ls -l';
      const exitSignal = 'SIGINT';
      const stub = getSpawnStub({ cmd, exitCode: null, exitSignal });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({
        cmd,
        signal: exitSignal,
        message: `Command failed: ${cmd}\nInterrupted by ${exitSignal}`,
      });
    });

    it('process does nothing when signaled with SIGSTOP and eventually times out', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal: 'SIGSTOP',
        timeout: 500,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(exec(cmd, partial<RawExecOptions>({}))).toReject();
    });

    it('process exits due to error', async () => {
      const cmd = 'ls -l';
      const errMsg = 'error message';
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal: null,
        error: new Error(errMsg),
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({ cmd: 'ls -l', message: 'error message' });
    });

    it('settles only once when multiple process events are emitted', async () => {
      const firstError = new Error('first error');
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal: null,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      const result = exec(cmd, partial<RawExecOptions>({}));

      stub.nodeChildProcess.emit('error', firstError);
      stub.nodeChildProcess.emit('error', new Error('second error'));
      stub.nodeChildProcess.emit('exit', 0, null);

      await expect(result).rejects.toMatchObject({
        cmd,
        message: firstError.message,
      });
    });

    it('process exits with error due to exceeded stdout maxBuffer', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal: null,
        stdout: 'some message',
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(
          cmd,
          partial<RawExecOptions>({
            maxBuffer: 5,
          }),
        ),
      ).rejects.toMatchObject({
        cmd: 'ls -l',
        message: 'stdout maxBuffer exceeded',
        stderr: '',
        stdout: '',
      });
    });

    it('process exits with error due to exceeded stderr maxBuffer', async () => {
      const stub = getSpawnStub({
        cmd,
        exitCode: null,
        exitSignal: null,
        stderr: 'some message',
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        exec(
          cmd,
          partial<RawExecOptions>({
            maxBuffer: 5,
          }),
        ),
      ).rejects.toMatchObject({
        cmd: 'ls -l',
        message: 'stderr maxBuffer exceeded',
        stderr: '',
        stdout: '',
      });
    });

    it('uses output writers instead of buffering stream output', async () => {
      const stdout = 'stdout writer output';
      const stdoutWriter: OutputWriter = {
        write: vi.fn(),
        toString: () => stdout,
      };
      const stderr = 'stderr writer output';
      const stderrWriter: OutputWriter = {
        write: vi.fn(),
        toString: () => stderr,
      };
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          cmd,
          partial<RawExecOptions>({
            maxBuffer: 1,
            outputWriters: { stderr: stderrWriter, stdout: stdoutWriter },
          }),
        ),
      ).resolves.toEqual({
        stderr,
        stdout,
      });

      expect(stdoutWriter.write).toHaveBeenCalledExactlyOnceWith(
        Buffer.from(stdout),
      );
      expect(stderrWriter.write).toHaveBeenCalledExactlyOnceWith(
        Buffer.from(stderr),
      );
    });

    it('uses stderr writer output in command errors', async () => {
      const stderr = 'stderr tail';
      const stderrWriter: OutputWriter = {
        write: vi.fn(),
        toString: () => stderr,
      };
      const stub = getSpawnStub({
        cmd,
        exitCode: 1,
        exitSignal: null,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await expect(
        exec(
          cmd,
          partial<RawExecOptions>({
            maxBuffer: 1,
            outputWriters: { stderr: stderrWriter },
          }),
        ),
      ).rejects.toMatchObject({
        message: `Command failed: ${cmd}\nstderr tail`,
        stderr,
      });
    });
  });

  describe('rawExec', () => {
    it('command exits with code 0', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      await expect(
        rawExec(cmd, partial<RawExecOptions>({ shell: 'bin/bash' })),
      ).resolves.toEqual({
        stderr,
        stdout,
      });
    });

    // GHSA-8wc6-vgrq-x6cf
    it('never extends the process environment', async () => {
      const cmd = 'ls -l';
      const stub = getSpawnStub({
        cmd,
        exitCode: 0,
        exitSignal: null,
        stdout,
        stderr,
      });
      execa.mockImplementationOnce((_cmd, _opts) => stub);

      await rawExec(cmd, partial<RawExecOptions>());

      expect(execa).toHaveBeenCalledWith(
        'ls',
        ['-l'],
        expect.objectContaining({ extendEnv: false }),
      );
    });

    describe('is instrumented', () => {
      beforeEach(() => {
        clearRepoSanitizedSecretsList();
        clearGlobalSanitizedSecretsList();
      });

      it('calls instrument function', async () => {
        const cmd = 'ls -l';
        const stub = getSpawnStub({
          cmd,
          exitCode: 0,
          exitSignal: null,
          stdout,
          stderr,
        });
        execa.mockImplementationOnce((_cmd, _opts) => stub);

        await rawExec(cmd, partial<RawExecOptions>({ shell: 'bin/bash' }));

        expect(instrument).toHaveBeenCalledTimes(1);
        expect(instrument).toHaveBeenCalledWith(
          'rawExec: ls -l',
          expect.any(Function),
        );
      });

      it('command name and arguments are sanitized', async () => {
        addSecretForSanitizing('ls', 'global');
        addSecretForSanitizing('npm_nOTValidSecret', 'repo');

        const cmd = 'ls -al /path/to/secret --npm-token npm_nOTValidSecret';
        const stub = getSpawnStub({
          cmd,
          exitCode: 0,
          exitSignal: null,
          stdout,
          stderr,
        });
        execa.mockImplementationOnce((_cmd, _opts) => stub);

        await rawExec(cmd, partial<RawExecOptions>({ shell: 'bin/bash' }));

        expect(instrument).toHaveBeenCalledTimes(1);
        expect(instrument).toHaveBeenCalledWith(
          'rawExec: **redacted** -al /path/to/secret --npm-token **redacted**',
          expect.any(Function),
        );
      });
    });
  });

  describe('handle gpid', () => {
    beforeEach(() => {
      vi.spyOn(process, 'kill');
    });

    afterEach(() => {
      vi.stubEnv('RENOVATE_X_EXEC_GPID_HANDLE', undefined);
      vi.restoreAllMocks();
    });

    it('calls process.kill on the gpid', async () => {
      vi.stubEnv('RENOVATE_X_EXEC_GPID_HANDLE', 'true');
      const cmd = 'ls -l';
      const exitSignal = 'SIGTERM';
      const stub = getSpawnStub({ cmd, exitCode: null, exitSignal });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      vi.mocked(process.kill).mockImplementationOnce((_pid, _signal) => true);
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({
        cmd,
        signal: exitSignal,
        message: `Command failed: ${cmd}\nInterrupted by ${exitSignal}`,
      });
      expect(process.kill).toHaveBeenCalledExactlyOnceWith(
        -stub.pid!,
        exitSignal,
      );
    });

    it('handles process.kill call on non existent gpid', async () => {
      vi.stubEnv('RENOVATE_X_EXEC_GPID_HANDLE', 'true');
      const cmd = 'ls -l';
      const exitSignal = 'SIGTERM';
      const stub = getSpawnStub({ cmd, exitCode: null, exitSignal });
      execa.mockImplementationOnce((_cmd, _opts) => stub);
      vi.mocked(process.kill).mockImplementationOnce((_pid, _signal) => {
        throw new Error();
      });
      await expect(
        exec(cmd, partial<RawExecOptions>({})),
      ).rejects.toMatchObject({
        cmd,
        signal: exitSignal,
        message: `Command failed: ${cmd}\nInterrupted by ${exitSignal}`,
      });
    });
  });
});
