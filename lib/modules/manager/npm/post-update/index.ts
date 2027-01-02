// TODO: types (#22198)
import {
  isNonEmptyStringAndNotWhitespace,
  isNullOrUndefined,
  isString,
} from '@sindresorhus/is';
import deepmerge from 'deepmerge';
import upath from 'upath';
import { GlobalConfig } from '../../../../config/global.ts';
import { logger } from '../../../../logger/index.ts';
import { ExternalHostError } from '../../../../types/errors/external-host-error.ts';
import { getEnv } from '../../../../util/env.ts';
import {
  ensureCacheDir,
  getSiblingFileName,
  readLocalFile,
  writeLocalFile,
} from '../../../../util/fs/index.ts';
import { getFile, getRepoStatus } from '../../../../util/git/index.ts';
import type { FileChange } from '../../../../util/git/types.ts';
import * as hostRules from '../../../../util/host-rules.ts';
import { newlineRegex, regEx } from '../../../../util/regex.ts';
import { ensureTrailingSlash } from '../../../../util/url.ts';
import { dump, parseSingleYaml } from '../../../../util/yaml.ts';
import { NpmDatasource } from '../../../datasource/npm/index.ts';
import { scm } from '../../../platform/scm.ts';
import type {
  ArtifactError,
  ArtifactNotice,
  NpmrcPackageFile,
  PostUpdateConfig,
  Upgrade,
} from '../../types.ts';
import { artifactErrorMessageFromExecError } from '../../util.ts';
import {
  NPM_CACHE_DIR,
  PNPM_CACHE_BASE_DIR,
  YARN_CACHE_DIR,
  YARN_GLOBAL_DIR,
} from '../constants.ts';
import { isTool } from '../dep-types.ts';
import { PNPM_CATALOG_DEPENDENCY } from '../extract/common/catalogs.ts';
import { getPnpmWorkspacePackagePaths } from '../extract/pnpm.ts';
import { getZeroInstallPaths } from '../extract/yarn.ts';
import type { NpmManagerData } from '../types.ts';
import {
  composeLockFile,
  parseLockFile,
  withNpmrcHostRules,
} from '../utils.ts';
import * as npm from './npm.ts';
import * as pnpm from './pnpm.ts';
import { processHostRules } from './rules.ts';
import type {
  AdditionalPackageFiles,
  DetermineLockFileDirsResult,
  WriteExistingFilesResult,
  YarnRcYmlFile,
} from './types.ts';
import * as yarn from './yarn.ts';

// Strips empty values, deduplicates, and returns the directories from filenames
function getDirs(arr: (string | null | undefined)[]): string[] {
  return Array.from(new Set(arr.filter(isString)));
}

export function determineLockFileDirs(
  config: PostUpdateConfig<NpmManagerData>,
  packageFiles: AdditionalPackageFiles,
): DetermineLockFileDirsResult {
  const npmLockDirs: (string | undefined)[] = [];
  const yarnLockDirs: (string | undefined)[] = [];
  const pnpmLockFileDirs: (string | undefined)[] = [];

  for (const upgrade of config.upgrades) {
    // v8 ignore else -- TODO: add test #40625
    if (
      upgrade.updateType === 'lockFileMaintenance' ||
      upgrade.isRemediation === true ||
      upgrade.isLockfileUpdate === true
    ) {
      yarnLockDirs.push(upgrade.managerData?.yarnLock);
      npmLockDirs.push(upgrade.managerData?.npmLock);
      pnpmLockFileDirs.push(upgrade.managerData?.pnpmLockFile);
    }
  }

  if (
    config.upgrades.every(
      (upgrade: Upgrade) =>
        upgrade.updateType === 'lockFileMaintenance' ||
        upgrade.isLockfileUpdate,
    )
  ) {
    return {
      yarnLockDirs: getDirs(yarnLockDirs),
      npmLockDirs: getDirs(npmLockDirs),
      pnpmLockFileDirs: getDirs(pnpmLockFileDirs),
    };
  }

  function getPackageFile(
    fileName: string,
  ): Partial<NpmrcPackageFile<NpmManagerData>> {
    logger.trace(`Looking for packageFile: ${fileName}`);

    for (const packageFile of packageFiles.npm!) {
      if (packageFile.packageFile === fileName) {
        logger.trace({ packageFile }, 'Found packageFile');
        return packageFile;
      }
      logger.trace('No match');
    }
    return {};
  }

  // TODO #22198
  for (const p of config.updatedPackageFiles!) {
    logger.trace(`Checking ${String(p.path)} for lock files`);
    const packageFile = getPackageFile(p.path);
    /* v8 ignore next -- needs test */
    if (!packageFile.managerData) {
      continue;
    }
    // push full lock file names and convert them later
    yarnLockDirs.push(packageFile.managerData.yarnLock);
    npmLockDirs.push(packageFile.managerData.npmLock);
    pnpmLockFileDirs.push(packageFile.managerData.pnpmLockFile);
  }

  return {
    yarnLockDirs: getDirs(yarnLockDirs),
    npmLockDirs: getDirs(npmLockDirs),
    pnpmLockFileDirs: getDirs(pnpmLockFileDirs),
  };
}

export async function writeExistingFiles(
  config: PostUpdateConfig<NpmManagerData>,
  packageFiles: AdditionalPackageFiles,
  originalNpmrcFiles = new Map<string, string>(),
): Promise<void> {
  if (!packageFiles.npm) {
    return;
  }
  const npmFiles = packageFiles.npm;
  logger.debug(
    { packageFiles: npmFiles.map((n) => n.packageFile) },
    'Writing package.json files',
  );
  for (const packageFile of npmFiles) {
    /* v8 ignore if -- TODO: add test #40625 */
    if (!packageFile.managerData) {
      continue;
    }
    // TODO #22198
    const basedir = upath.dirname(packageFile.packageFile!);
    const npmrc = packageFile.npmrc;
    const npmrcFilename = upath.join(basedir, '.npmrc');
    // Write out the file unless the npmrc came from the workspace
    // npmrcFilename will be set whenever the file was read from disk during extract
    const isNpmrcOwnFile =
      npmrcFilename === packageFile.managerData.npmrcFileName ||
      !packageFile.managerData.npmrcFileName;
    if (isString(npmrc) && isNpmrcOwnFile) {
      try {
        if (!originalNpmrcFiles.has(npmrcFilename)) {
          const originalNpmrc = await readLocalFile(npmrcFilename, 'utf8');
          if (isString(originalNpmrc)) {
            originalNpmrcFiles.set(npmrcFilename, originalNpmrc);
          }
        }
        await writeLocalFile(npmrcFilename, npmrc.replace(regEx(/\n?$/), '\n'));
      } catch (err) /* v8 ignore next -- TODO: add test #40625 */ {
        logger.warn({ npmrcFilename, err }, 'Error writing .npmrc');
      }
    }
    const npmLock = packageFile.managerData.npmLock;
    if (npmLock) {
      const npmLockPath = npmLock;
      logger.debug(`Writing ${npmLock}`);
      let existingNpmLock: string;
      try {
        existingNpmLock = (await getFile(npmLock)) ?? '';
      } catch (err) /* v8 ignore next -- TODO: add test #40625 */ {
        logger.warn({ err }, 'Error reading npm lock file');
        existingNpmLock = '';
      }
      const { detectedIndent, lockFileParsed: npmLockParsed } =
        parseLockFile(existingNpmLock);
      if (npmLockParsed) {
        const packageNames =
          'packages' in npmLockParsed
            ? Object.keys(npmLockParsed.packages)
            : [];
        const widens: string[] = [];
        let lockFileChanged = false;
        for (const upgrade of config.upgrades) {
          if (upgrade.lockFiles && !upgrade.lockFiles.includes(npmLock)) {
            continue;
          }
          if (!upgrade.managerData) {
            continue;
          }
          if (
            upgrade.rangeStrategy === 'widen' &&
            upgrade.managerData.npmLock === npmLock
          ) {
            // TODO #22198
            widens.push(upgrade.depName!);
          }
          const { depName } = upgrade;
          const oldVersion = upgrade.lockedVersion ?? upgrade.currentVersion;
          // tool upgrades (`engines`, `packageManager`, `devEngines`, `volta`) don't map to lock file entries
          const isToolUpdate = isTool(upgrade);
          if ('packages' in npmLockParsed && !isToolUpdate) {
            for (const packageName of packageNames) {
              if (
                packageName === `node_modules/${depName}` ||
                packageName.startsWith(`node_modules/${depName}/`)
              ) {
                logger.trace({ packageName }, 'Massaging out package name');
                lockFileChanged = true;
                delete npmLockParsed.packages[packageName];
                continue;
              }
              if (
                !depName ||
                !oldVersion ||
                // Workspace entries (e.g. `packages/app`) and the root entry
                // are link targets: `node_modules/<name>` points at them with
                // `link: true`, so deleting one breaks npm with EMISSINGTARGET.
                !packageName.startsWith('node_modules/')
              ) {
                continue;
              }
              // Lockstep monorepo siblings (e.g. vue -> @vue/server-renderer)
              // pin the updated dep to its exact old version. Left in the lock
              // they cannot resolve against the new version and npm fails with
              // ERESOLVE, so massage them out too and let npm re-resolve them.
              const entry = npmLockParsed.packages[packageName];
              const pinned =
                entry?.peerDependencies?.[depName] === oldVersion ||
                entry?.dependencies?.[depName] === oldVersion ||
                entry?.optionalDependencies?.[depName] === oldVersion;
              if (pinned) {
                logger.trace(
                  { packageName, depName, oldVersion },
                  'Massaging out lockstep sibling',
                );
                lockFileChanged = true;
                delete npmLockParsed.packages[packageName];
              }
            }
          }
        }
        // v8 ignore else -- TODO: add test #40625
        if (widens.length) {
          logger.debug(
            `Removing ${String(widens)} from ${npmLock} to force an update`,
          );
          lockFileChanged = true;
          try {
            if ('dependencies' in npmLockParsed && npmLockParsed.dependencies) {
              widens.forEach((depName) => {
                // TODO #22198
                delete npmLockParsed.dependencies![depName];
              });
            }
          } catch /* v8 ignore next -- TODO: add test #40625 */ {
            logger.warn(
              { npmLock },
              'Error massaging package-lock.json for widen',
            );
          }
        }
        // v8 ignore else -- TODO: add test #40625
        if (lockFileChanged) {
          logger.debug('Massaging npm lock file before writing to disk');
          existingNpmLock = composeLockFile(npmLockParsed, detectedIndent);
        }
        await writeLocalFile(npmLockPath, existingNpmLock);
      }
    }
  }
}

async function restoreNpmrcFiles(
  originalNpmrcFiles: Map<string, string>,
): Promise<void> {
  for (const [npmrcFilename, originalNpmrc] of originalNpmrcFiles) {
    try {
      await writeLocalFile(npmrcFilename, originalNpmrc);
    } catch (err) {
      logger.warn({ npmrcFilename, err }, 'Error restoring .npmrc');
    }
  }
}

export async function writeUpdatedPackageFiles(
  config: PostUpdateConfig,
): Promise<void> {
  logger.trace({ config }, 'writeUpdatedPackageFiles');
  logger.debug('Writing any updated package files');
  if (!config.updatedPackageFiles) {
    logger.debug('No files found');
    return;
  }
  // prefer artifact content when it updates the same file (e.g. pnpm-workspace.yaml)
  const artifactContents = new Map<string, string>();
  if (config.updatedArtifacts) {
    for (const artifact of config.updatedArtifacts) {
      if (artifact.type === 'addition' && artifact.contents) {
        artifactContents.set(artifact.path, artifact.contents.toString());
      }
    }
  }
  const supportedLockFiles = ['package-lock.json', 'yarn.lock'];
  for (const packageFile of config.updatedPackageFiles) {
    if (packageFile.type !== 'addition') {
      continue;
    }
    if (
      supportedLockFiles.some((fileName) => packageFile.path.endsWith(fileName))
    ) {
      logger.debug(`Writing lock file: ${packageFile.path}`);
      // TODO #22198

      await writeLocalFile(packageFile.path, packageFile.contents!);
      continue;
    }
    if (!(
      packageFile.path.endsWith('package.json') ||
      packageFile.path.endsWith('pnpm-workspace.yaml') ||
      packageFile.path.endsWith('.yarnrc.yml')
    )) {
      continue;
    }
    const contents =
      artifactContents.get(packageFile.path) ?? packageFile.contents!;
    logger.debug(`Writing ${packageFile.path}`);
    await writeLocalFile(packageFile.path, contents);
  }
}

/* v8 ignore next -- needs test */
async function updateYarnOffline(
  lockFileDir: string,
  updatedArtifacts: FileChange[],
): Promise<void> {
  try {
    const resolvedPaths: string[] = [];
    const yarnrcYml = await getFile(upath.join(lockFileDir, '.yarnrc.yml'));
    const yarnrc = await getFile(upath.join(lockFileDir, '.yarnrc'));

    // As .yarnrc.yml overrides .yarnrc in Yarn 1 (https://git.io/JUcco)
    // both files may exist, so check for .yarnrc.yml first
    if (yarnrcYml) {
      // Yarn 2 (offline cache and zero-installs)
      const paths = getZeroInstallPaths(yarnrcYml);
      resolvedPaths.push(...paths.map((p) => upath.join(lockFileDir, p)));
    } else if (yarnrc) {
      // Yarn 1 (offline mirror)
      const mirrorLine = yarnrc
        .split(newlineRegex)
        .find((line) => line.startsWith('yarn-offline-mirror '));
      if (mirrorLine) {
        const mirrorPath = ensureTrailingSlash(
          mirrorLine.split(' ')[1].replace(regEx(/"/g), ''),
        );
        resolvedPaths.push(upath.join(lockFileDir, mirrorPath));
      }
    }
    logger.debug({ resolvedPaths }, 'updateYarnOffline resolvedPaths');

    if (resolvedPaths.length) {
      const status = await getRepoStatus();
      for (const f of status.modified.concat(status.not_added)) {
        if (resolvedPaths.some((p) => f.startsWith(p))) {
          updatedArtifacts.push({
            type: 'addition',
            path: f,
            contents: await readLocalFile(f),
          });
        }
      }
      for (const f of status.deleted || []) {
        if (resolvedPaths.some((p) => f.startsWith(p))) {
          updatedArtifacts.push({ type: 'deletion', path: f });
        }
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error updating yarn offline packages');
  }
}

// TODO: move to ./yarn.ts
// exported for testing
export async function updateYarnBinary(
  lockFileDir: string,
  updatedArtifacts: FileChange[],
  existingYarnrcYmlContent: string | undefined | null,
): Promise<string | undefined | null> {
  let yarnrcYml = existingYarnrcYmlContent;
  try {
    const yarnrcYmlFilename = upath.join(lockFileDir, '.yarnrc.yml');
    if (isNullOrUndefined(yarnrcYml)) {
      yarnrcYml = (await getFile(yarnrcYmlFilename)) ?? undefined;
    }
    const newYarnrcYml = await readLocalFile(yarnrcYmlFilename, 'utf8');
    if (!isString(yarnrcYml) || !isString(newYarnrcYml)) {
      return existingYarnrcYmlContent;
    }

    // TODO: use schema (#9610)
    const oldYarnPath = parseSingleYaml<YarnRcYmlFile>(yarnrcYml)?.yarnPath;
    const newYarnPath = parseSingleYaml<YarnRcYmlFile>(newYarnrcYml)?.yarnPath;
    if (
      !isNonEmptyStringAndNotWhitespace(oldYarnPath) ||
      !isNonEmptyStringAndNotWhitespace(newYarnPath)
    ) {
      return existingYarnrcYmlContent;
    }

    const oldYarnFullPath = upath.join(lockFileDir, oldYarnPath);
    const newYarnFullPath = upath.join(lockFileDir, newYarnPath);
    logger.debug({ oldYarnPath, newYarnPath }, 'Found updated Yarn binary');

    yarnrcYml = yarnrcYml.replace(oldYarnPath, newYarnPath);
    updatedArtifacts.push(
      {
        type: 'addition',
        path: yarnrcYmlFilename,
        contents: yarnrcYml,
      },
      {
        type: 'deletion',
        path: oldYarnFullPath,
      },
      {
        type: 'addition',
        path: newYarnFullPath,
        contents: await readLocalFile(newYarnFullPath, 'utf8'),
        isExecutable: true,
      },
    );
  } catch (err) /* v8 ignore next -- TODO: add test #40625 */ {
    logger.error({ err }, 'Error updating Yarn binary');
  }
  return existingYarnrcYmlContent && yarnrcYml;
}

// A catalog update can regenerate a workspace member's own lockfile in the
// same pnpm install. Only collect lockfiles from members using these entries.
async function getPnpmCatalogMemberLocks(
  rootLock: string,
  upgrades: Upgrade[],
  packageFiles: NonNullable<AdditionalPackageFiles['npm']>,
): Promise<string[]> {
  const entries = new Set(
    upgrades
      .filter((upgrade) =>
        upgrade.depType?.startsWith(`${PNPM_CATALOG_DEPENDENCY}.`),
      )
      .map((upgrade) => `${upgrade.depType}:${upgrade.depName}`),
  );
  if (!entries.size) {
    return [];
  }
  const candidates = new Map<string, string>();
  for (const file of packageFiles) {
    const lock = file.managerData?.pnpmLockFile;
    if (!lock || lock === rootLock || !file.packageFile) {
      continue;
    }
    const usesEntry = file.deps?.some((dep) => {
      if (!dep.currentValue?.startsWith('catalog:')) {
        return false;
      }
      const name = dep.currentValue.slice('catalog:'.length) || 'default';
      return entries.has(`${PNPM_CATALOG_DEPENDENCY}.${name}:${dep.depName}`);
    });
    if (usesEntry) {
      candidates.set(
        upath.join(GlobalConfig.get('localDir'), file.packageFile),
        lock,
      );
    }
  }
  if (!candidates.size) {
    return [];
  }
  const workspaceFile = getSiblingFileName(rootLock, 'pnpm-workspace.yaml');
  const members = await getPnpmWorkspacePackagePaths(workspaceFile);
  return getDirs(members.map((path) => candidates.get(path)));
}

async function getAdditionalFilesInner(
  config: PostUpdateConfig<NpmManagerData>,
  packageFiles: AdditionalPackageFiles,
  originalNpmrcFiles: Map<string, string>,
): Promise<WriteExistingFilesResult> {
  logger.trace({ config }, 'getAdditionalFiles');
  const artifactErrors: ArtifactError[] = [];
  const artifactNotices: ArtifactNotice[] = [];
  const updatedArtifacts: FileChange[] = [];
  const npmFiles = packageFiles.npm;
  if (!npmFiles?.length) {
    return { artifactErrors, artifactNotices, updatedArtifacts };
  }
  if (config.skipArtifactsUpdate) {
    logger.debug('Skipping lock file generation');
    return { artifactErrors, artifactNotices, updatedArtifacts };
  }
  logger.debug('Getting updated lock files');
  if (config.isLockFileMaintenance && config.reuseExistingBranch) {
    const branchExists = await scm.branchExists(config.branchName);
    if (branchExists) {
      logger.debug('Skipping lockFileMaintenance update');
      return { artifactErrors, artifactNotices, updatedArtifacts };
    }
  }
  const dirs = determineLockFileDirs(config, packageFiles);
  logger.trace({ dirs }, 'lock file dirs');
  await writeExistingFiles(config, packageFiles, originalNpmrcFiles);
  await writeUpdatedPackageFiles(config);

  const { additionalNpmrcContent, additionalYarnRcYml } = processHostRules();

  // This isn't passed directly to the child process, so no need to filter.
  // But pass custom env and user vars.
  const env = {
    ...getEnv(),
    NPM_CONFIG_CACHE: await ensureCacheDir(NPM_CACHE_DIR),
    YARN_CACHE_FOLDER: await ensureCacheDir(YARN_CACHE_DIR),
    YARN_GLOBAL_FOLDER: await ensureCacheDir(YARN_GLOBAL_DIR),
    npm_config_store: await ensureCacheDir(PNPM_CACHE_BASE_DIR),
    NODE_ENV: 'dev',
  };

  let token: string | undefined;
  try {
    ({ token } = hostRules.find({
      hostType: 'github',
      url: 'https://api.github.com/',
    }));
    // v8 ignore next -- TODO: add test #40625
    token = token ? `${token}@` : token;
  } catch (err) /* v8 ignore next -- TODO: add test #40625 */ {
    logger.warn({ err }, 'Error getting token for packageFile');
  }
  const tokenRe = regEx(`${token ?? ''}`, 'g', false);
  for (const npmLock of dirs.npmLockDirs) {
    const lockFileDir = upath.dirname(npmLock);
    await withNpmrcHostRules(
      lockFileDir,
      additionalNpmrcContent,
      async (npmrcContent) => {
        const fileName = upath.basename(npmLock);
        logger.debug(`Generating ${fileName} for ${lockFileDir}`);
        const upgrades = config.upgrades.filter(
          (upgrade) => upgrade.managerData?.npmLock === npmLock,
        );
        const res = await npm.generateLockFile(
          lockFileDir,
          env,
          fileName,
          config,
          upgrades,
          npmrcContent,
        );
        if (res.error) {
          /* v8 ignore next -- needs test */
          if (res.stderr?.includes('No matching version found for')) {
            for (const upgrade of config.upgrades) {
              if (
                res.stderr.includes(
                  `No matching version found for ${upgrade.depName}`,
                )
              ) {
                logger.debug(
                  { dependency: upgrade.depName, type: 'npm' },
                  'lock file failed for the dependency being updated - skipping branch creation',
                );
                const err = new Error(
                  'lock file failed for the dependency being updated - skipping branch creation',
                );
                throw new ExternalHostError(err, NpmDatasource.id);
              }
            }
          }

          artifactErrors.push({
            fileName: npmLock,
            stderr: res.stderr,
          });
        } else if (res.lockFile) {
          if (res.minimumReleaseAgeNotice) {
            artifactNotices.push({
              file: npmLock,
              message: res.minimumReleaseAgeNotice,
            });
          }
          if (res.beforeFallback) {
            const message =
              'npm `--before` could not be enforced because existing locked packages were published after the `minimumReleaseAge` cutoff. This will resolve after the next lock file maintenance run.';
            logger.warn({ npmLock }, message);
            artifactNotices.push({ file: npmLock, message });
          }
          const existingContent = await getFile(
            npmLock,
            config.reuseExistingBranch ? config.branchName : config.baseBranch,
          );
          if (res.lockFile === existingContent) {
            logger.debug(`${npmLock} hasn't changed`);
          } else {
            logger.debug(`${npmLock} needs updating`);
            updatedArtifacts.push({
              type: 'addition',
              path: npmLock,
              // TODO: can this be undefined? (#22198)

              contents: res.lockFile.replace(tokenRe, ''),
            });
          }
        }
      },
    );
  }

  for (const yarnLock of dirs.yarnLockDirs) {
    const lockFileDir = upath.dirname(yarnLock);
    let yarnRcYmlFilename: string | undefined;
    let existingYarnrcYmlContent: string | undefined | null;
    await withNpmrcHostRules(lockFileDir, additionalNpmrcContent, async () => {
      if (additionalYarnRcYml) {
        yarnRcYmlFilename = getSiblingFileName(yarnLock, '.yarnrc.yml');
        existingYarnrcYmlContent = await readLocalFile(
          yarnRcYmlFilename,
          'utf8',
        );
        // v8 ignore else -- TODO: add test #40625
        if (existingYarnrcYmlContent) {
          try {
            // TODO: use schema (#9610)
            const existingYarnrRcYml = parseSingleYaml<Record<string, unknown>>(
              existingYarnrcYmlContent,
            );

            const updatedYarnYrcYml = deepmerge(
              existingYarnrRcYml,
              yarn.fuzzyMatchAdditionalYarnrcYml(
                additionalYarnRcYml,
                existingYarnrRcYml,
              ),
            );

            await writeLocalFile(yarnRcYmlFilename, dump(updatedYarnYrcYml));
            logger.debug('Added authentication to .yarnrc.yml');
          } catch (err) {
            logger.warn({ err }, 'Error appending .yarnrc.yml content');
          }
        }
      }
      logger.debug(`Generating yarn.lock for ${lockFileDir}`);
      const lockFileName = upath.join(lockFileDir, 'yarn.lock');
      const upgrades = config.upgrades.filter(
        (upgrade) => upgrade.managerData?.yarnLock === yarnLock,
      );
      const res = await yarn.generateLockFile(
        lockFileDir,
        env,
        config,
        upgrades,
      );
      if (res.error) {
        /* v8 ignore next -- needs test */
        if (res.stderr?.includes(`Couldn't find any versions for`)) {
          for (const upgrade of config.upgrades) {
            if (
              res.stderr.includes(
                `Couldn't find any versions for \\"${upgrade.depName}\\"`,
              )
            ) {
              logger.debug(
                { dependency: upgrade.depName, type: 'yarn' },
                'lock file failed for the dependency being updated - skipping branch creation',
              );
              throw new ExternalHostError(
                new Error(
                  'lock file failed for the dependency being updated - skipping branch creation',
                ),
                NpmDatasource.id,
              );
            }
          }
        }

        artifactErrors.push({
          fileName: yarnLock,
          stderr: artifactErrorMessageFromExecError(res, ''),
        });
      } else {
        const existingContent = await getFile(
          lockFileName,
          config.reuseExistingBranch ? config.branchName : config.baseBranch,
        );
        if (res.lockFile === existingContent) {
          logger.debug("yarn.lock hasn't changed");
        } else {
          logger.debug('yarn.lock needs updating');
          updatedArtifacts.push({
            type: 'addition',
            path: lockFileName,
            // TODO #22198
            contents: res.lockFile!,
          });
          await updateYarnOffline(lockFileDir, updatedArtifacts);
        }

        /* v8 ignore next -- needs test */
        if (upgrades.some(yarn.isYarnUpdate)) {
          existingYarnrcYmlContent = await updateYarnBinary(
            lockFileDir,
            updatedArtifacts,
            existingYarnrcYmlContent,
          );
        }
      }
    });
    /* v8 ignore next -- needs test */
    if (existingYarnrcYmlContent) {
      // TODO #22198
      await writeLocalFile(yarnRcYmlFilename!, existingYarnrcYmlContent);
    }
  }

  const pnpmLocks = new Map<string, string | null | undefined>();
  for (const pnpmLockFile of dirs.pnpmLockFileDirs) {
    const lockFileDir = upath.dirname(pnpmLockFile);
    await withNpmrcHostRules(
      lockFileDir,
      additionalNpmrcContent,
      async (npmrcContent) => {
        logger.debug(`Generating pnpm-lock.yaml for ${lockFileDir}`);
        const upgrades = config.upgrades.filter(
          (upgrade) => upgrade.managerData?.pnpmLockFile === pnpmLockFile,
        );
        const res = await pnpm.generateLockFile(
          lockFileDir,
          env,
          config,
          upgrades,
          npmrcContent,
        );
        // Renovate shows artifact notices only if there are no artifact
        // errors, so a failed pnpm run reports the notice with its error
        if (res.minimumReleaseAgeNotice && !res.error) {
          artifactNotices.push({
            file: pnpmLockFile,
            message: res.minimumReleaseAgeNotice,
          });
        }
        if (res.error) {
          /* v8 ignore next -- needs test */
          if (res.stdout?.includes(`No compatible version found:`)) {
            for (const upgrade of config.upgrades) {
              if (
                res.stdout.includes(
                  `No compatible version found: ${upgrade.depName}`,
                )
              ) {
                logger.debug(
                  { dependency: upgrade.depName, type: 'pnpm' },
                  'lock file failed for the dependency being updated - skipping branch creation',
                );
                throw new ExternalHostError(
                  Error(
                    'lock file failed for the dependency being updated - skipping branch creation',
                  ),
                  NpmDatasource.id,
                );
              }
            }
          }

          const stderr = artifactErrorMessageFromExecError(res, '');
          artifactErrors.push({
            fileName: pnpmLockFile,
            stderr: res.minimumReleaseAgeNotice
              ? `${res.minimumReleaseAgeNotice}\n\n${stderr}`
              : stderr,
          });
        } else {
          pnpmLocks.set(pnpmLockFile, res.lockFile);
          const members = await getPnpmCatalogMemberLocks(
            pnpmLockFile,
            upgrades,
            npmFiles,
          );
          for (const path of members) {
            const contents = await readLocalFile(path, 'utf8');
            if (isString(contents)) {
              pnpmLocks.set(path, contents);
            }
          }
        }
      },
    );
  }

  const ref = config.reuseExistingBranch
    ? config.branchName
    : config.baseBranch;
  for (const [path, contents] of pnpmLocks) {
    if (contents === (await getFile(path, ref))) {
      logger.debug(`${path} hasn't changed`);
      continue;
    }
    logger.debug(`${path} needs updating`);
    // TODO: can be undefined? (#22198)
    updatedArtifacts.push({ type: 'addition', path, contents: contents! });
  }

  return { artifactErrors, artifactNotices, updatedArtifacts };
}

export async function getAdditionalFiles(
  config: PostUpdateConfig,
  packageFiles: AdditionalPackageFiles,
): Promise<WriteExistingFilesResult> {
  const originalNpmrcFiles = new Map<string, string>();
  try {
    return await getAdditionalFilesInner(
      // The branch config carries the manager data of every upgrade untyped; the npm post-update only reads the optional npm fields of it.
      config as PostUpdateConfig<NpmManagerData>,
      packageFiles,
      originalNpmrcFiles,
    );
  } finally {
    await restoreNpmrcFiles(originalNpmrcFiles);
  }
}
