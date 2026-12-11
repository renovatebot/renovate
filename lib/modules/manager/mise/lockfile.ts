import upath from 'upath';
import { localPathExists, readLocalFile } from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { MiseLockFile, MiseLockTool } from './schema.ts';
import { MiseMonorepoFile } from './schema.ts';
import type { MiseConfigType, MiseLockFileLocation } from './types.ts';

/**
 * The config files in a directory that can make it a monorepo root, highest
 * precedence first, as mise reads them.
 * Matches MISE_CONFIG_FILENAMES in mise's src/config/mod.rs, without conf.d.
 */
const rootConfigFiles = [
  '.mise.toml',
  'mise.toml',
  'mise/config.toml',
  '.mise/config.toml',
  '.config/mise.toml',
  '.config/mise/mise.toml',
  '.config/mise/config.toml',
];

/**
 * Matches the part of a config path below the directory it configures, such
 * as `.config/mise.toml` or `.mise/conf.d/node.toml`.
 */
const configLayoutRegex = regEx(
  /(?:^|\/)(?:\.config\/mise\/(?:conf\.d\/.+|[^/]+)|\.config\/[^/]+|(?:\.mise|mise)\/(?:conf\.d\/.+|config[^/]*))$/,
);

/** The directory that a mise config file configures. */
function getConfigRoot(configPath: string): string {
  const match = configLayoutRegex.exec(configPath);
  const dir = match
    ? configPath.slice(0, match.index)
    : upath.dirname(configPath);
  return dir || '.';
}

interface MonorepoRoot {
  lockfile: boolean;
  lockDir: string;
  configPath: string;
}

/**
 * Reads the monorepo settings of the configs in `dir`. As in mise, the
 * highest-precedence config that sets each setting wins, and the root's lock
 * files go in `.config/` when `.config/mise.toml` declares the root.
 * Returns `null` when `dir` is not a monorepo root.
 */
async function readMonorepoRoot(dir: string): Promise<MonorepoRoot | null> {
  let monorepoRoot: boolean | undefined;
  let lockfile: boolean | undefined;
  let declaredIn = '';
  for (const name of rootConfigFiles) {
    const path = upath.join(dir, name);
    if (!(await localPathExists(path))) {
      continue;
    }
    const config = MiseMonorepoFile.parse(await readLocalFile(path, 'utf8'));
    monorepoRoot ??= config.monorepo_root;
    lockfile ??= config.monorepo.lockfile;
    if (config.monorepo_root) {
      declaredIn ||= name;
    }
  }
  if (!monorepoRoot) {
    return null;
  }
  const lockDir =
    declaredIn === '.config/mise.toml' ? upath.join(dir, '.config') : dir;
  return {
    lockfile: lockfile === true,
    lockDir,
    configPath: upath.join(dir, declaredIn),
  };
}

/**
 * Finds the lock file that `mise lock` updates for a mise config file.
 *
 * That's the lock file beside the config, unless the nearest monorepo root
 * at or above the config's directory sets `[monorepo] lockfile = true`: then
 * every project's tools are locked in the root's lock files. The root lock
 * file keeps the config's name, such as `mise.test.lock` for `mise.test.toml`.
 * Matches mise's lockfile_path_for_config() and monorepo_lockfile_dir() logic.
 *
 * TODO: from mise 2027.6.0 an unset `[monorepo] lockfile` means `true` too.
 *
 * @see https://mise.jdx.dev/dev-tools/mise-lock.html#monorepos
 */
export async function findLockFile(
  configPath: string,
): Promise<MiseLockFileLocation> {
  const lockFileName = getLockFileName(configPath);
  for (let dir = getConfigRoot(configPath); ; dir = upath.dirname(dir)) {
    const root = await readMonorepoRoot(dir);
    if (root?.lockfile) {
      const rootLockFileName = upath.join(
        root.lockDir,
        upath.basename(lockFileName),
      );
      return rootLockFileName === lockFileName
        ? { lockFileName }
        : { lockFileName: rootLockFileName, rootConfigPath: root.configPath };
    }
    if (root || dir === '.') {
      return { lockFileName };
    }
  }
}

/**
 * Parses the config file name to determine its type (local, env-specific, or default).
 * Used to derive the correct lock file name and `mise lock` flags.
 */
export function getConfigType(configPath: string): MiseConfigType {
  const filename = upath.basename(configPath);
  const isLocal = filename.endsWith('.local.toml');
  // Patterns: mise.{env}.toml, mise.{env}.local.toml, .mise.{env}.toml, config.{env}.toml
  const envMatch = regEx(
    /^(?:\.?mise|config)\.(?<env>[^.]+)(?:\.local)?\.toml$/,
  ).exec(filename);
  const env =
    envMatch?.groups?.env === 'local' ? undefined : envMatch?.groups?.env;
  return { isLocal, env };
}

/**
 * Derives the lock file path from a mise config file path.
 * Matches mise's lockfile_path_for_config() logic from src/lockfile.rs
 */
export function getLockFileName(configPath: string): string {
  const dirname = upath.dirname(configPath);
  const parentDirname = upath.basename(dirname);

  // For conf.d files, lock file goes in parent directory
  const lockDir = parentDirname === 'conf.d' ? upath.dirname(dirname) : dirname;

  const { isLocal, env } = getConfigType(configPath);

  let lockFileName: string;
  if (env && isLocal) {
    lockFileName = `mise.${env}.local.lock`;
  } else if (env) {
    lockFileName = `mise.${env}.lock`;
  } else if (isLocal) {
    lockFileName = 'mise.local.lock';
  } else {
    lockFileName = 'mise.lock';
  }

  return upath.join(lockDir, lockFileName);
}

/**
 * Derives the directory where `mise lock` writes the native dependency
 * sidecars (such as `uv.lock` or `aube-lock.yaml`) for a lock file.
 * Matches mise's sidecar_root() logic from src/lockfile/graph.rs
 *
 * @see https://mise.jdx.dev/dev-tools/mise-lock.html#native-dependency-sidecars
 */
export function getSidecarDir(lockFileName: string): string {
  const dirname = upath.dirname(lockFileName);
  const basename = upath.basename(dirname);

  let sidecarDir: string;
  if (basename === '.mise') {
    sidecarDir = upath.join(dirname, 'locks');
  } else if (
    basename === 'mise' &&
    upath.basename(upath.dirname(dirname)) === '.config'
  ) {
    sidecarDir = upath.join(dirname, 'locks');
  } else if (basename === '.config') {
    sidecarDir = upath.join(dirname, 'mise', 'locks');
  } else {
    sidecarDir = upath.join(dirname, '.mise', 'locks');
  }

  // non-default lock files keep their sidecars in a subdirectory named after them
  if (upath.basename(lockFileName) !== 'mise.lock') {
    sidecarDir = upath.join(sidecarDir, upath.basename(lockFileName, '.lock'));
  }

  return sidecarDir;
}

/**
 * Get the locked version for a dependency from the parsed lock file.
 *
 * Mise lock files use different key formats depending on whether a tool is in
 * the mise registry:
 * - Registry tools (e.g., node, python): key is the short name ("node")
 * - Non-registry tools (e.g., ubi:owner/repo): key is the full name ("ubi:owner/repo")
 *
 * When a user specifies "core:node" in their config, mise resolves it to the
 * registry short name "node" in the lock file. But "aqua:cli/cli" (not in
 * registry) stays as "aqua:cli/cli" in the lock file.
 *
 * We use a fallback approach (Option A) rather than checking the registry (Option B):
 *
 * Option A (implemented): Try full depName first, then try stripped short name.
 *   Pros: Simple, no registry dependency, works even if Renovate's registry
 *         is out of sync with mise's registry.
 *   Cons: Theoretical collision risk if both "foo" and "backend:foo" exist
 *         in the same lock file (practically impossible - mise wouldn't generate this).
 *
 * Option B (not implemented): Check miseTooling/asdfTooling to determine if
 *   the tool is in the registry, then use short name or full name accordingly.
 *   Pros: Matches mise's exact logic.
 *   Cons: More complex, requires passing registry data, fails if Renovate's
 *         registry doesn't include a tool that mise's registry does.
 *
 * Option A is preferred because it's simpler, has no practical downsides, and
 * doesn't couple lock file parsing to Renovate's registry coverage.
 */
export function getLockedVersion(
  lockFileData: MiseLockFile,
  depName: string,
  selector?: string,
): string | undefined {
  const lockedTools = getLockedTool(lockFileData, depName);
  if (!lockedTools?.length) {
    return undefined;
  }

  // The lock file can contain multiple entries for a tool when it is
  // declared with different selectors (for example in a task and globally).
  // Prefer the entry that records the configured selector. Older lock files
  // do not contain specifiers, so fall back to matching the resolved version.
  const matchingTool = selector
    ? (lockedTools.find((tool) => tool.specifiers?.includes(selector)) ??
      lockedTools.find((tool) => tool.version.startsWith(selector)))
    : undefined;

  return matchingTool?.version ?? lockedTools[0].version;
}

/**
 * Returns the lockfile entries for a dependency, using the same backend-name
 * fallback as getLockedVersion().
 */
export function getLockedTool(
  lockFileData: MiseLockFile,
  depName: string,
): MiseLockTool[] | undefined {
  // Try full name first (for non-registry tools like ubi:, aqua:)
  let lockedTools = lockFileData.tools[depName];

  // If not found and has backend prefix, try stripped name (for registry tools)
  if (!lockedTools) {
    const delimiterIndex = depName.indexOf(':');
    if (delimiterIndex !== -1) {
      const shortName = depName.substring(delimiterIndex + 1);
      lockedTools = lockFileData.tools[shortName];
    }
  }

  return lockedTools;
}
