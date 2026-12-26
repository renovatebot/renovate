import { isNonEmptyStringAndNotWhitespace } from '@sindresorhus/is';
import { quote } from 'shlex';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { findGithubToken } from '../../../util/check-token.ts';
import { exec } from '../../../util/exec/index.ts';
import type {
  ExecOptions,
  ExtraEnv,
  ToolConstraint,
} from '../../../util/exec/types.ts';
import { readLocalFile, writeLocalFile } from '../../../util/fs/index.ts';
import { collectFileChanges } from '../../../util/git/file-changes.ts';
import { getRepoStatus } from '../../../util/git/index.ts';
import type { FileChange } from '../../../util/git/types.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { regEx } from '../../../util/regex.ts';
import { api as miseVersioning } from '../../versioning/semver/index.ts';
import type {
  ToolConstraintsConfig,
  UpdateArtifact,
  UpdateArtifactsResult,
} from '../types.ts';
import {
  artifactErrorResult,
  fileChangesToArtifactResults,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';
import { getIncludingConfigFiles } from './include-tree.ts';
import { findLockFile, getConfigType, getSidecarDir } from './lockfile.ts';
import { MiseLockFile } from './schema.ts';
import { getOrderedMiseRegistryBackends } from './upgradeable-tooling.ts';

/**
 * First mise release that supports the features this manager relies on:
 * `MISE_SAFE=1` safe mode (a hard boundary against project config executing
 * code during `mise lock`) and `mise lock --bump` (advancing fuzzy selectors).
 *
 * Safe mode (jdx/mise#11146) and lockfile bumping (jdx/mise#11145) merged after
 * v2026.7.11 and first shipped in v2026.7.12.
 *
 * @see https://github.com/jdx/mise/pull/11146
 * @see https://github.com/jdx/mise/pull/11145
 * @see https://mise.jdx.dev/configuration/settings.html#safe
 */
const MISE_SAFE_MODE_MIN_VERSION = '2026.7.12';

/**
 * Detects the mise version that will actually run, by executing `mise version`.
 * `mise version` only prints the binary's version — it does not load or execute
 * project configuration — so it is safe to run even without allowlisting.
 *
 * Output looks like `2026.7.12 macos-arm64 (2026-07-21)`; we take the leading
 * `major.minor.patch`. Returns `null` if the probe fails or cannot be parsed,
 * in which case callers fall back to the conservative (pre-safe-mode) behavior.
 */
async function detectMiseVersion(
  execOptions: ExecOptions,
): Promise<string | null> {
  try {
    const { stdout } = await exec('mise version', execOptions);
    const version = regEx(/\d+\.\d+\.\d+/).exec(stdout)?.[0];
    if (version && miseVersioning.isVersion(version)) {
      return version;
    }
    logger.debug({ stdout }, 'Could not parse mise version output');
    return null;
  } catch (err) {
    logger.debug({ err }, 'Failed to determine mise version');
    return null;
  }
}

/** True when `version` is at or above the safe-mode / `--bump` release. */
function versionSupportsSafeFeatures(version: string | null): boolean {
  if (!version) {
    return false;
  }
  return (
    miseVersioning.equals(version, MISE_SAFE_MODE_MIN_VERSION) ||
    miseVersioning.isGreaterThan(version, MISE_SAFE_MODE_MIN_VERSION)
  );
}

function isPythonTool(toolName: string): boolean {
  return toolName.startsWith('pipx:') || toolName.startsWith('pypi:');
}

function needsPythonTools(
  updatedDeps: UpdateArtifact['updatedDeps'],
  lockFileContents: (string | null)[],
): boolean {
  const lockedToolNames = new Set<string>();
  for (const lockFileContent of lockFileContents) {
    const parsed = MiseLockFile.safeParse(lockFileContent);
    const lockedTools = parsed.success ? parsed.data.tools : {};

    for (const [toolName, entries] of Object.entries(lockedTools)) {
      const hasPythonBackend = entries.some(
        ({ backend }) => backend && isPythonTool(backend),
      );
      if (isPythonTool(toolName) || hasPythonBackend) {
        return true;
      }
      lockedToolNames.add(toolName);
    }
  }

  return updatedDeps.some(({ depName }) => {
    if (!isNonEmptyStringAndNotWhitespace(depName)) {
      return false;
    }
    if (isPythonTool(depName)) {
      return true;
    }
    if (depName.includes(':') || lockedToolNames.has(depName)) {
      return false;
    }
    const backends = getOrderedMiseRegistryBackends(depName);
    return 'pipx' in backends || 'pypi' in backends;
  });
}

/**
 * Resolver tools that mise may invoke while running `mise lock`, for instance to convert an inexact version like `1` against the npm registry.
 *
 * NOTE: this will install all relevant tools, regardless of what the given mise configuration uses.
 *
 * In safe mode, mise resolves versions without node, npm, Go, or Ruby.
 * Both modes include Python and uv when pipx or pypi tools are detected.
 *
 * @see https://mise.jdx.dev/dev-tools/backends/npm.html
 * @see https://mise.jdx.dev/dev-tools/backends/go.html
 * @see https://mise.jdx.dev/dev-tools/backends/gem.html
 * @see https://mise.jdx.dev/dev-tools/backends/pypi.html#dependency-locking
 */
async function getMiseLockToolConstraints(
  config: ToolConstraintsConfig,
  miseConstraint: string | undefined,
  needsPython: boolean,
  safeMode = false,
): Promise<ToolConstraint[]> {
  const miseToolConstraint: ToolConstraint = {
    toolName: 'mise',
    constraint: miseConstraint,
  };
  const pythonToolConstraints: ToolConstraint[] = [];
  if (needsPython) {
    pythonToolConstraints.push(
      {
        toolName: 'python',
        constraint: await resolveToolConstraint(config, 'python'),
      },
      {
        toolName: 'uv',
        constraint: await resolveToolConstraint(config, 'uv'),
      },
    );
  }
  if (safeMode) {
    return [miseToolConstraint, ...pythonToolConstraints];
  }
  return [
    miseToolConstraint,
    {
      toolName: 'node',
      constraint: await resolveToolConstraint(config, 'node'),
    },
    {
      toolName: 'npm',
      constraint: await resolveToolConstraint(config, 'npm'),
    },
    {
      // the golang tool is constrained by the `go` constraint
      toolName: 'golang',
      constraint: await resolveToolConstraint(config, 'go'),
    },
    {
      toolName: 'ruby',
      constraint: await resolveToolConstraint(config, 'ruby'),
    },
    ...pythonToolConstraints,
  ];
}

/**
 * Collects the native dependency sidecars which `mise lock` wrote beside the
 * lock file. The lock file records each sidecar's path and digest, so they
 * have to be committed together. A version change moves a sidecar to a new
 * directory, so this includes new untracked files and deleted ones.
 *
 * @see https://mise.jdx.dev/dev-tools/mise-lock.html#native-dependency-sidecars
 */
async function getSidecarChanges(lockFileName: string): Promise<FileChange[]> {
  const status = await getRepoStatus(getSidecarDir(lockFileName));
  return collectFileChanges(status);
}

/**
 * A mise config file whose lock file `mise lock` updates.
 */
interface LockTarget {
  configFileName: string;
  lockFileName: string;
  rootConfigPath?: string;
  originalLockFileContent: string | null;
}

/**
 * Gets the lock files of the config files which include `packageFileName`,
 * each once.
 *
 * @see https://mise.jdx.dev/configuration.html#include
 */
async function getIncludingLockTargets(
  packageFileName: string,
): Promise<LockTarget[]> {
  const targets: LockTarget[] = [];
  const lockFileNames = new Set<string>();
  for (const configFileName of await getIncludingConfigFiles(packageFileName)) {
    const { lockFileName, rootConfigPath } = await findLockFile(configFileName);
    if (lockFileNames.has(lockFileName)) {
      continue;
    }
    const originalLockFileContent = await readLocalFile(lockFileName, 'utf8');
    if (originalLockFileContent) {
      lockFileNames.add(lockFileName);
      targets.push({
        configFileName,
        lockFileName,
        rootConfigPath,
        originalLockFileContent,
      });
    }
  }
  return targets;
}

/**
 * Updates mise lock files when dependencies are updated.
 * Runs `mise lock` for lock file maintenance or `mise lock <tools>` for targeted updates,
 * for the lock file of the package file and the lock files of the config files which include it.
 */
export async function updateArtifacts({
  packageFileName,
  updatedDeps,
  newPackageFileContent,
  newLockFileContent,
  config,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  const { lockFileName, rootConfigPath } = await findLockFile(packageFileName);
  const originalLockFileContent = await readLocalFile(lockFileName, 'utf8');
  const targets: LockTarget[] = [];

  // `mise lock` normally executes the project's mise config, so it requires
  // `allowedUnsafeExecutions`. When the mise that will run supports safe mode,
  // we instead run with `MISE_SAFE=1`, which is a hard boundary against the
  // config executing code — so the allowlist is not required on that path.
  const allowlist = GlobalConfig.get('allowedUnsafeExecutions');
  const miseAllowlisted = allowlist.includes('mise');

  // mise locks the tools of a local `include` file in the lock file of the
  // config file which includes it. Safe mode skips `include` entries, and lock
  // file maintenance updates those lock files through their own config files.
  if (miseAllowlisted && !config.isLockFileMaintenance) {
    const includingTargets = await getIncludingLockTargets(packageFileName);
    if (includingTargets.length) {
      logger.debug(
        `Updating the mise lock files of the config files which include ${packageFileName}: ${includingTargets.map((target) => target.lockFileName).join(', ')}`,
      );
      targets.push(...includingTargets);
    }
  }

  // When an including config shares the package file's lock file, such as a
  // monorepo root lock file, lock it from there: mise doesn't load an
  // included file from its own directory.
  const hasLockFile = !!(newLockFileContent ?? originalLockFileContent);
  if (
    hasLockFile &&
    !targets.some((target) => target.lockFileName === lockFileName)
  ) {
    targets.unshift({
      configFileName: packageFileName,
      lockFileName,
      rootConfigPath,
      originalLockFileContent,
    });
  }
  if (!targets.length) {
    logger.debug({ lockFileName }, 'No mise lock file found');
    return null;
  }

  // The mise version is needed to decide safe mode (untrusted path) and
  // `mise lock --bump` (lock file maintenance). Detect it at runtime rather
  // than requiring a pinned `constraints.mise`. Skip the probe when it cannot
  // change the outcome: an allowlisted, non-maintenance run behaves the same
  // regardless of version.
  const miseConstraint = await resolveToolConstraint(config, 'mise');
  let miseSupportsSafeFeatures = false;
  if (!miseAllowlisted || config.isLockFileMaintenance) {
    const miseVersion = await detectMiseVersion({
      cwdFile: packageFileName,
      toolConstraints: [{ toolName: 'mise', constraint: miseConstraint }],
      docker: {},
    });
    miseSupportsSafeFeatures = versionSupportsSafeFeatures(miseVersion);
  }

  const safeMode = !miseAllowlisted && miseSupportsSafeFeatures;
  if (!miseAllowlisted && !safeMode) {
    logger.once.warn(
      { safeModeMinVersion: MISE_SAFE_MODE_MIN_VERSION },
      '`mise lock` requires either `mise` in `allowedUnsafeExecutions`, or a mise version that supports safe mode',
    );
    return null;
  }

  let lockArgs: string;
  if (config.isLockFileMaintenance) {
    // Lock file maintenance means "update to the latest versions". Plain
    // `mise lock` only refreshes metadata for already-locked versions, so use
    // `mise lock --bump` to also advance fuzzy selectors (e.g. `node = "22"`)
    // to the latest matching version. `--bump` requires a new enough mise, so
    // fall back to a plain refresh when the version cannot be guaranteed.
    lockArgs = miseSupportsSafeFeatures ? ' --bump' : '';
  } else {
    const tools = updatedDeps
      .map(({ depName }) => depName)
      .filter(isNonEmptyStringAndNotWhitespace)
      .map(quote)
      .join(' ');
    lockArgs = tools ? ` ${tools}` : '';
  }

  const extraEnv: ExtraEnv = {};
  if (safeMode) {
    extraEnv.MISE_SAFE = '1';
  }
  const token = findGithubToken(
    hostRules.find({
      hostType: 'github',
      url: 'https://api.github.com/',
    }),
  );
  if (token) {
    extraEnv.GITHUB_TOKEN = token;
  }
  const lockFileContents = targets.map((target) =>
    target.lockFileName === lockFileName
      ? (newLockFileContent ?? target.originalLockFileContent)
      : target.originalLockFileContent,
  );
  const toolConstraints = await getMiseLockToolConstraints(
    config,
    miseConstraint,
    needsPythonTools(updatedDeps, lockFileContents),
    safeMode,
  );

  const results: UpdateArtifactsResult[] = [];
  const sidecarChanges = new Map<string, FileChange>();
  for (const target of targets) {
    const { isLocal, env } = getConfigType(target.configFileName);
    const localFlag = isLocal ? ' --local' : '';
    const lockCmd = `mise lock${localFlag}${lockArgs}`;

    const execOptions: ExecOptions = {
      cwdFile: target.configFileName,
      extraEnv: env ? { ...extraEnv, MISE_ENV: env } : extraEnv,
      toolConstraints,
      docker: {},
    };

    // `mise trust` is only needed on the allowlisted path. In safe mode mise
    // loads untrusted config without a trust prompt (the config is inert — it
    // can neither execute code nor inject environment), so the trust step is
    // unnecessary and is skipped. With a monorepo root lock file, mise also
    // loads the root's config, so that is trusted too.
    const configDir = upath.dirname(target.configFileName);
    const trustPaths = [upath.basename(target.configFileName)];
    if (target.rootConfigPath) {
      trustPaths.push(upath.relative(configDir, target.rootConfigPath));
    }
    const commands = safeMode
      ? [lockCmd]
      : [...trustPaths.map((path) => `mise trust ${quote(path)}`), lockCmd];

    try {
      if (newLockFileContent && target.lockFileName === lockFileName) {
        await writeLocalFile(target.lockFileName, newLockFileContent);
      }
      const lockFileResults = await updateLockFile({
        lockFileName: target.lockFileName,
        existingLockFileContent: target.originalLockFileContent,
        packageFile: { path: packageFileName, contents: newPackageFileContent },
        run: () => exec(commands, execOptions),
      });
      results.push(...coerceArray(lockFileResults));
      // the sidecar directory of one lock file can contain another's, like
      // `.mise/locks/mise.test` for `mise.test.lock` in `.mise/locks`
      for (const change of await getSidecarChanges(target.lockFileName)) {
        sidecarChanges.set(change.path, change);
      }
    } catch (err) {
      /* v8 ignore if -- defensive rethrow, not worth testing */
      if (err.message === TEMPORARY_ERROR) {
        throw err;
      }

      logger.warn(
        { err, lockFileName: target.lockFileName },
        'Error updating mise lock file',
      );
      results.push(...artifactErrorResult(target.lockFileName, err));
    }
  }
  results.push(...fileChangesToArtifactResults([...sidecarChanges.values()]));
  return results.length ? results : null;
}
