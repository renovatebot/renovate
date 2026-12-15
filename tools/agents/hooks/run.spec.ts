import { EventEmitter } from 'node:events';
import { join } from 'node:path';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

const { access } = vi.hoisted(() => ({
  access: vi.fn<(path: string) => Promise<void>>(),
}));
vi.mock('node:fs/promises', () => ({ access }));

const { readStdin } = vi.hoisted(() => ({
  readStdin: vi.fn<() => Promise<string>>(),
}));
vi.mock('./utils/stdin.ts', () => ({ readStdin }));

const hookRan = vi.fn();

const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
  throw new Error('process.exit');
});
const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {
  // keep the test output clean
});

const root = join(import.meta.dirname, '../../..');
const gitArgs = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
const installOptions = { cwd: root, stdio: ['ignore', 2, 2] };

/** A child process that prints `stdout` and closes with the exit code. */
function child(code: number | null, stdout = ''): EventEmitter {
  const out = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  const proc = Object.assign(new EventEmitter(), { stdout: out });
  process.nextTick(() => {
    out.emit('data', stdout);
    proc.emit('close', code);
  });
  return proc;
}

/** Mocks the git calls for the session cwd and this repository. */
function mockCommonDirs(cwdDir: string | null): void {
  spawn
    .mockImplementationOnce(() =>
      cwdDir ? child(0, `${cwdDir}\n`) : child(128),
    )
    .mockImplementationOnce(() => child(0, '/repo/.git\n'));
}

describe('tools/agents/hooks/run', () => {
  const argv = process.argv;

  beforeEach(() => {
    vi.resetModules();
    vi.doMock('./pretooluse-check.ts', () => {
      hookRan();
      return {};
    });
    process.argv = ['node', 'run.ts', 'pretooluse'];
    readStdin.mockResolvedValue(JSON.stringify({ cwd: '/repo/lib' }));
  });

  afterEach(() => {
    process.argv = argv;
  });

  it('exits with code 1 for an unknown hook', async () => {
    process.argv = ['node', 'run.ts', 'unknown'];

    await expect(import('./run.ts')).rejects.toThrow('process.exit');

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(hookRan).not.toHaveBeenCalled();
  });

  it('skips the hook in another repository', async () => {
    mockCommonDirs('/other/.git');

    await expect(import('./run.ts')).rejects.toThrow('process.exit');

    expect(spawn).toHaveBeenNthCalledWith(1, 'git', gitArgs, {
      cwd: '/repo/lib',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(access).not.toHaveBeenCalled();
    expect(hookRan).not.toHaveBeenCalled();
  });

  it('skips the hook outside of a git repository', async () => {
    mockCommonDirs(null);

    await expect(import('./run.ts')).rejects.toThrow('process.exit');

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(hookRan).not.toHaveBeenCalled();
  });

  it('runs the hook when git is missing', async () => {
    spawn.mockImplementation(() => {
      throw new Error('spawn git ENOENT');
    });
    access.mockResolvedValue(undefined);

    await import('./run.ts');

    expect(hookRan).toHaveBeenCalledOnce();
  });

  it.each(['not json', '{}'])(
    'leaves the input %s to the hook',
    async (input) => {
      readStdin.mockResolvedValue(input);
      access.mockResolvedValue(undefined);

      await import('./run.ts');

      expect(spawn).not.toHaveBeenCalled();
      expect(hookRan).toHaveBeenCalledOnce();
    },
  );

  it('runs the hook without installing when node_modules exists', async () => {
    mockCommonDirs('/repo/.git');
    access.mockResolvedValue(undefined);

    await import('./run.ts');

    expect(access).toHaveBeenCalledWith(join(root, 'node_modules'));
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(hookRan).toHaveBeenCalledOnce();
  });

  it('installs the dependencies before running the hook', async () => {
    mockCommonDirs('/repo/.git');
    access.mockRejectedValue(new Error('ENOENT'));
    spawn.mockImplementation(() => child(0));

    await import('./run.ts');

    expect(spawn).toHaveBeenNthCalledWith(
      3,
      'mise',
      ['install'],
      installOptions,
    );
    expect(spawn).toHaveBeenNthCalledWith(
      4,
      'pnpm',
      ['install'],
      installOptions,
    );
    expect(hookRan).toHaveBeenCalledOnce();
  });

  it('continues when mise is missing', async () => {
    mockCommonDirs('/repo/.git');
    access.mockRejectedValue(new Error('ENOENT'));
    spawn
      .mockImplementationOnce(() => {
        throw new Error('spawn mise ENOENT');
      })
      .mockImplementationOnce(() => child(0));

    await import('./run.ts');

    expect(errorSpy).toHaveBeenCalledWith(
      'mise is not installed or failed — skipping',
    );
    expect(hookRan).toHaveBeenCalledOnce();
  });

  it('exits with code 1 when pnpm install fails', async () => {
    mockCommonDirs('/repo/.git');
    access.mockRejectedValue(new Error('ENOENT'));
    spawn
      .mockImplementationOnce(() => child(0))
      .mockImplementationOnce(() => child(1));

    await expect(import('./run.ts')).rejects.toThrow('process.exit');

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(hookRan).not.toHaveBeenCalled();
  });
});
