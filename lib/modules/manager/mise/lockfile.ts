import upath from 'upath';
import { findUpLocal, readLocalFile } from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { MiseLockFile, MiseLockTool } from './schema.ts';
import { MiseMonorepoFile } from './schema.ts';
import type { MiseConfigType } from './types.ts';

/**
 * The base config files that can declare a monorepo root, relative to the
 * root directory.
 */
const monorepoConfigFiles = [
  '.config/mise/config.toml',
  '.config/mise.toml',
  'mise/config.toml',
  'mise.toml',
  '.mise/config.toml',
  '.mise.toml',
];

/** The directory that a base config file in `monorepoConfigFiles` configures. */
function getConfigRootDir(configFile: string): string {
  const depth = monorepoConfigFiles
    .find((name) => configFile === name || configFile.endsWith(`/${name}`))!
    .split('/').length;
  let dir = configFile;
  for (let i = 0; i < depth; i += 1) {
    dir = upath.dirname(dir);
  }
  return dir;
}

/**
 * Finds the lock file that `mise lock` updates for a mise config file.
 *
 * That's the lock file beside the config, unless the nearest monorepo root
 * above it sets `[monorepo] lockfile = true`: then every project's tools are
 * locked in the root's lock file, in `.config/` when the root's config is
 * `.config/mise.toml`. The root lock file keeps the config's name, such as
 * `mise.test.lock` for `mise.test.toml`.
 * Matches mise's lockfile_path_for_config() and monorepo_lockfile_dir() logic.
 *
 * TODO: from mise 2027.6.0 an unset `[monorepo] lockfile` means `true` too.
 *
 * @see https://mise.jdx.dev/dev-tools/mise-lock.html#monorepos
 */
export async function findLockFileName(configPath: string): Promise<string> {
  const lockFileName = getLockFileName(configPath);
  const lockDir = upath.dirname(lockFileName);
  let searchDir = upath.dirname(lockDir);
  while (searchDir !== lockDir) {
    const rootConfig = await findUpLocal(monorepoConfigFiles, searchDir);
    if (!rootConfig) {
      break;
    }
    const rootDir = getConfigRootDir(rootConfig);
    const settings = MiseMonorepoFile.parse(
      await readLocalFile(rootConfig, 'utf8'),
    );
    if (settings.monorepo_root) {
      if (settings.monorepo.lockfile !== true) {
        break;
      }
      const rootLockDir = rootConfig.endsWith('.config/mise.toml')
        ? upath.dirname(rootConfig)
        : rootDir;
      return upath.join(rootLockDir, upath.basename(lockFileName));
    }
    if (rootDir === '.') {
      break;
    }
    searchDir = upath.dirname(rootDir);
  }
  return lockFileName;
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
): string | undefined {
  return getLockedTool(lockFileData, depName)?.[0]?.version;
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
