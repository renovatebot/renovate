// Runs a hook script for this repository, installing the dependencies first
// when the checkout has none yet. Only Node.js built-ins are used here, the
// hooks need the packages.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { readStdin } from './utils/stdin.ts';

const hooks = ['cwdchanged', 'pretooluse', 'sessionstart'];

const hook = process.argv[2];
if (!hooks.includes(hook)) {
  console.error(`Unknown hook: ${hook}`);
  process.exit(1);
}

const root = join(import.meta.dirname, '../../..');

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the git directory shared by all worktrees of the repository.
 */
async function getCommonDir(dir: string): Promise<string | null> {
  try {
    const child = spawn(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    const [code] = await once(child, 'close');
    return code === 0 ? out.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Runs a command in the repository root, with its output on stderr so that
 * stdout stays free for the hook output.
 */
async function run(cmd: string, args: string[]): Promise<boolean> {
  try {
    const child = spawn(cmd, args, { cwd: root, stdio: ['ignore', 2, 2] });
    const [code] = await once(child, 'close');
    return code === 0;
  } catch {
    return false;
  }
}

function getCwd(input: string): string | null {
  try {
    const { cwd } = JSON.parse(input) as Record<string, unknown>;
    return typeof cwd === 'string' ? cwd : null;
  } catch {
    return null;
  }
}

// skip the hook when the session works in another repository; the hook
// reports invalid input itself
const cwd = getCwd(await readStdin());
if (cwd) {
  const commonDir = await getCommonDir(cwd);
  const ownCommonDir = await getCommonDir(root);
  if (commonDir !== ownCommonDir) {
    process.exit(0);
  }
}

if (!(await pathExists(join(root, 'node_modules')))) {
  if (!(await run('mise', ['install']))) {
    console.error('mise is not installed or failed — skipping');
  }
  if (!(await run('pnpm', ['install']))) {
    console.error('pnpm install failed');
    process.exit(1);
  }
}

await import(`./${hook}-check.ts`);
