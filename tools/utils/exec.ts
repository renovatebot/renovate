import { setTimeout } from 'node:timers/promises';
import type { Options } from 'execa';
import { execa } from 'execa';

const maxBuffer = 20 * 1024 * 1024;

/** execa options producing text output, which excludes the binary encodings */
export type TextOptions = Extract<
  Options,
  { readonly encoding?: 'utf8' | 'utf16le' }
>;

/** Result of {@link exec}, typed the way execa merges the options */
export type ExecResult<T extends TextOptions> = Awaited<
  ReturnType<typeof execa<T & { encoding: 'utf8' }>>
>;

/**
 * Execute a command asynchronously using execa
 */
export async function exec<T extends TextOptions = Record<never, never>>(
  cmd: string,
  args: string[] = [],
  opts?: T,
): Promise<ExecResult<T>> {
  const options = { ...opts, maxBuffer, encoding: 'utf8' } as T & {
    encoding: 'utf8';
  };
  return await execa(cmd, args, options);
}

/**
 * Creates an error without stack trace, for failures whose output is already
 * in the log.
 */
export function commandError(message: string): Error {
  const err = new Error(message);
  err.stack = `${err.name}: ${err.message}`;
  return err;
}

export interface RunOptions {
  /** Number of retries after a failure, none by default. */
  tries?: number;
  /** Delay before each retry in milliseconds. */
  delay?: number;
}

/**
 * Runs a command with its output going straight to the log, retries it on
 * failure and throws a one-line error when the last try fails.
 */
export async function run(
  cmd: string,
  args: string[] = [],
  opts: RunOptions = {},
): Promise<void> {
  for (let tries = opts.tries ?? 0; ; tries--) {
    const result = await execa(cmd, args, { reject: false, stdio: 'inherit' });
    if (!result.failed) {
      return;
    }
    const message = result.shortMessage ?? `Command failed: ${cmd}`;
    if (result.signal || tries <= 0) {
      throw commandError(message);
    }
    console.warn(message);
    if (opts.delay) {
      console.log(`Retrying in ${opts.delay / 1000}s ...`);
      await setTimeout(opts.delay);
    }
  }
}
