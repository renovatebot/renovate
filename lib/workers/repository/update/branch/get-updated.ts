import { isNonEmptyArray, isObject } from '@sindresorhus/is';
import type { ReleaseType } from 'semver';
import { GlobalConfig } from '../../../../config/global.ts';
import { WORKER_FILE_UPDATE_FAILED } from '../../../../constants/error-messages.ts';
import { logger } from '../../../../logger/index.ts';
import { extractPackageFile, get } from '../../../../modules/manager/index.ts';
import type {
  ArtifactError,
  ArtifactNotice,
  ManagerApi,
  PackageFile,
  UpdateArtifact,
  UpdateArtifactsConfig,
  UpdateArtifactsResult,
} from '../../../../modules/manager/types.ts';
import { coerceArray } from '../../../../util/array.ts';
import { getFile } from '../../../../util/git/index.ts';
import type { FileAddition, FileChange } from '../../../../util/git/types.ts';
import { coerceString } from '../../../../util/string.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../../types.ts';
import { normalizeDepNames } from '../../extract/manager-files.ts';
import { doAutoReplace } from './auto-replace.ts';

export interface PackageFilesResult {
  artifactErrors: ArtifactError[];
  reuseExistingBranch?: boolean;
  updatedPackageFiles: FileChange[];
  updatedArtifacts: FileChange[];
  artifactNotices: ArtifactNotice[];
}

interface PendingVersionBump {
  upgrade: BranchUpgradeConfig;
  bumpPackageVersion: NonNullable<ManagerApi['bumpPackageVersion']>;
  packageFileVersion: string;
  bumpVersion: ReleaseType;
  content: string;
}

function recordPendingVersionBump(
  pendingBumps: Map<string, PendingVersionBump>,
  packageFile: string,
  upgrade: BranchUpgradeConfig,
  content: string,
): void {
  const bumpPackageVersion = get(upgrade.manager, 'bumpPackageVersion');
  if (
    !bumpPackageVersion ||
    !upgrade.bumpVersion ||
    !upgrade.packageFileVersion
  ) {
    return;
  }
  // Overwrite so the last eligible upgrade wins, matching previous regex manager behavior
  pendingBumps.set(packageFile, {
    upgrade,
    bumpPackageVersion,
    packageFileVersion: upgrade.packageFileVersion,
    bumpVersion: upgrade.bumpVersion,
    content,
  });
}

async function applyPendingVersionBumps(
  pendingBumps: Map<string, PendingVersionBump>,
  updatedFileContents: Record<string, string>,
  nonUpdatedFileContents: Record<string, string>,
  reuseExistingBranch: boolean,
): Promise<boolean> {
  for (const [packageFile, pendingBump] of pendingBumps) {
    const {
      upgrade,
      bumpPackageVersion,
      packageFileVersion,
      bumpVersion,
      content,
    } = pendingBump;
    const currentContent = updatedFileContents[packageFile] ?? content;
    const { bumpedContent: newContent } = await bumpPackageVersion(
      currentContent,
      packageFileVersion,
      bumpVersion,
      packageFile,
    );
    if (!newContent) {
      if (reuseExistingBranch) {
        logger.debug(
          `Rebasing branch after error bumping package version in ${packageFile}`,
        );
        return true;
      }
      logger.debug(
        { existingContent: currentContent, config: upgrade },
        'Error bumping package version',
      );
      throw new Error(WORKER_FILE_UPDATE_FAILED);
    }
    if (newContent !== currentContent) {
      if (reuseExistingBranch) {
        logger.debug(
          `Need to bump package version in ${packageFile}, so will rebase first`,
        );
        return true;
      }
      logger.debug(`Bumping version in ${packageFile}`);
      updatedFileContents[packageFile] = newContent;
      delete nonUpdatedFileContents[packageFile];
    }
  }
  return false;
}

async function getFileContent(
  updatedFileContents: Record<string, string>,
  filePath: string,
  config: BranchConfig,
): Promise<string | null> {
  let fileContent: string | null = updatedFileContents[filePath];
  if (!fileContent) {
    fileContent = await getFile(
      filePath,
      config.reuseExistingBranch ? config.branchName : config.baseBranch,
    );
  }
  return fileContent;
}

function sortPackageFiles(
  config: BranchConfig,
  manager: string,
  packageFiles: FilePath[],
): void {
  const managerPackageFiles = config.packageFiles?.[manager];
  if (!managerPackageFiles) {
    return;
  }
  packageFiles.sort((lhs, rhs) => {
    const lhsIndex = managerPackageFiles.findIndex(
      (entry) => entry.packageFile === lhs.path,
    );
    const rhsIndex = managerPackageFiles.findIndex(
      (entry) => entry.packageFile === rhs.path,
    );
    return lhsIndex - rhsIndex;
  });
}

function hasAny(set: Set<string>, targets: Iterable<string>): boolean {
  for (const target of targets) {
    if (set.has(target)) {
      return true;
    }
  }
  return false;
}

function getUpdatedLockFileContent(
  updatedDeps: BranchUpgradeConfig[],
  updatedFileContents: Record<string, string>,
): string | undefined {
  for (const upgrade of updatedDeps) {
    const lockFiles = [upgrade.lockFile, ...coerceArray(upgrade.lockFiles)];
    for (const lockFile of lockFiles) {
      if (lockFile && updatedFileContents[lockFile] !== undefined) {
        return updatedFileContents[lockFile];
      }
    }
  }

  return undefined;
}

function removeUnrefreshedLockfileOnlyChanges(
  packageFiles: FileChange[],
  updatedDeps: BranchUpgradeConfig[],
  results: UpdateArtifactsResult[] | null,
): string[] {
  const removedLockFiles: string[] = [];
  const refreshedFiles = new Set(
    coerceArray(results).flatMap((result) =>
      result.file ? [result.file.path] : [],
    ),
  );
  const lockFiles = new Set(
    updatedDeps
      .filter((upgrade) => upgrade.isLockfileOnly)
      .flatMap((upgrade) => [
        upgrade.lockFile,
        ...coerceArray(upgrade.lockFiles),
      ]),
  );
  for (let index = packageFiles.length - 1; index >= 0; index -= 1) {
    const path = packageFiles[index].path;
    if (lockFiles.has(path) && !refreshedFiles.has(path)) {
      packageFiles.splice(index, 1);
      removedLockFiles.push(path);
    }
  }
  return removedLockFiles;
}

function reportUnrefreshedLockfileOnlyChanges(
  removedLockFiles: string[],
  results: UpdateArtifactsResult[] | null,
  artifactErrors: ArtifactError[],
): void {
  const artifactErrorFiles = new Set(
    coerceArray(results).flatMap((result) =>
      result.artifactError ? [result.artifactError.fileName] : [],
    ),
  );
  for (const lockFile of removedLockFiles) {
    if (!artifactErrorFiles.has(lockFile)) {
      artifactErrors.push({
        fileName: lockFile,
        stderr: 'Lockfile-only update could not be refreshed',
      });
    }
  }
}

function removeSupersededLockFileChanges(
  packageFiles: FileChange[],
  updatedDeps: BranchUpgradeConfig[],
  results: UpdateArtifactsResult[] | null,
): void {
  const artifactFiles = new Set(
    coerceArray(results).flatMap((result) =>
      result.file ? [result.file.path] : [],
    ),
  );
  const lockFiles = new Set(
    updatedDeps
      .filter((upgrade) => upgrade.isLockfileOnly)
      .flatMap((upgrade) => [
        upgrade.lockFile,
        ...coerceArray(upgrade.lockFiles),
      ]),
  );
  for (let index = packageFiles.length - 1; index >= 0; index -= 1) {
    const path = packageFiles[index].path;
    if (lockFiles.has(path) && artifactFiles.has(path)) {
      packageFiles.splice(index, 1);
    }
  }
}

type FilePath = Pick<FileChange, 'path'>;

function getManagersForPackageFiles<T extends FilePath>(
  packageFiles: T[],
  managerPackageFiles: Record<string, Set<string>>,
): Set<string> {
  const packageFileNames = packageFiles.map((packageFile) => packageFile.path);
  return new Set(
    Object.keys(managerPackageFiles).filter((manager) =>
      hasAny(managerPackageFiles[manager], packageFileNames),
    ),
  );
}

function getPackageFilesForManager<T extends FilePath>(
  packageFiles: T[],
  managerPackageFiles: Set<string>,
): T[] {
  return packageFiles.filter((packageFile) =>
    managerPackageFiles.has(packageFile.path),
  );
}

export async function getUpdatedPackageFiles(
  config: BranchConfig,
): Promise<PackageFilesResult> {
  logger.trace({ config });
  const reuseExistingBranch = config.reuseExistingBranch!;
  logger.debug(
    `manager.getUpdatedPackageFiles() reuseExistingBranch=${reuseExistingBranch}`,
  );
  let updatedFileContents: Record<string, string> = {};
  const nonUpdatedFileContents: Record<string, string> = {};
  const managerPackageFiles: Record<string, Set<string>> = {};
  const packageFileUpdatedDeps: Record<string, BranchUpgradeConfig[]> = {};
  const lockFileMaintenanceFiles: string[] = [];
  const pendingBumps = new Map<string, PendingVersionBump>();
  let firstUpdate = true;
  for (const upgrade of config.upgrades) {
    const manager = upgrade.manager;
    const packageFile = upgrade.packageFile!;
    const depName = upgrade.depName!;
    // TODO: fix types, can be undefined (#22198)
    const newVersion = upgrade.newVersion!;
    const currentVersion = upgrade.currentVersion!;
    const updateLockedDependency = get(manager, 'updateLockedDependency')!;
    managerPackageFiles[manager] ??= new Set<string>();
    managerPackageFiles[manager].add(packageFile);
    packageFileUpdatedDeps[packageFile] ??= [];
    packageFileUpdatedDeps[packageFile].push({ ...upgrade });
    const packageFileContent = await getFileContent(
      updatedFileContents,
      packageFile,
      config,
    );
    let lockFileContent: string | null = null;
    const lockFile = upgrade.lockFile ?? upgrade.lockFiles?.[0] ?? '';
    if (lockFile) {
      lockFileContent = await getFileContent(
        updatedFileContents,
        lockFile,
        config,
      );
    }
    const isLockFileMissing = !!lockFile && !lockFileContent;
    // istanbul ignore if
    const isFileMissing = !packageFileContent || isLockFileMissing;
    if (reuseExistingBranch && isFileMissing) {
      logger.debug(
        { packageFile, depName },
        'Rebasing branch after file not found',
      );
      return getUpdatedPackageFiles({
        ...config,
        reuseExistingBranch: false,
      });
    }
    if (upgrade.updateType === 'lockFileMaintenance') {
      lockFileMaintenanceFiles.push(packageFile);
    } else if (upgrade.isRemediation) {
      const { status, files } = await updateLockedDependency({
        ...upgrade,
        depName,
        newVersion,
        currentVersion,
        packageFile,
        packageFileContent: packageFileContent!,
        lockFile,
        lockFileContent: lockFileContent!,
        allowParentUpdates: true,
        allowHigherOrRemoved: true,
      });
      if (reuseExistingBranch && status !== 'already-updated') {
        logger.debug(
          { lockFile, depName, status },
          'Need to retry branch as it is not already up-to-date',
        );
        return getUpdatedPackageFiles({
          ...config,
          reuseExistingBranch: false,
        });
      }
      if (files) {
        updatedFileContents = { ...updatedFileContents, ...files };
        Object.keys(files).forEach(
          (file) => delete nonUpdatedFileContents[file],
        );
      }
      if (status === 'update-failed' || status === 'unsupported') {
        upgrade.remediationNotPossible = true;
      }
    } else if (upgrade.isLockfileUpdate) {
      if (updateLockedDependency) {
        const { status, files } = await updateLockedDependency({
          ...upgrade,
          depName,
          newVersion,
          currentVersion,
          packageFile,
          packageFileContent: packageFileContent!,
          lockFile,
          lockFileContent: lockFileContent!,
          allowParentUpdates: false,
        });
        if (status === 'unsupported') {
          // incompatible lock file
          if (!updatedFileContents[packageFile]) {
            nonUpdatedFileContents[packageFile] = packageFileContent!;
          }
        } else if (status === 'already-updated') {
          logger.debug(
            `Upgrade of ${depName} to ${newVersion} is already done in existing branch`,
          );
        } else {
          // something changed
          if (reuseExistingBranch) {
            logger.debug(
              { lockFile, depName, status },
              'Need to retry branch as upgrade requirements are not mets',
            );
            return getUpdatedPackageFiles({
              ...config,
              reuseExistingBranch: false,
            });
          }
          if (files) {
            updatedFileContents = { ...updatedFileContents, ...files };
            Object.keys(files).forEach(
              (file) => delete nonUpdatedFileContents[file],
            );
          }
        }
      } else {
        logger.debug(
          { manager },
          'isLockFileUpdate without updateLockedDependency',
        );
        if (
          reuseExistingBranch &&
          get(manager, 'updateArtifacts') &&
          !config.skipArtifactsUpdate
        ) {
          logger.debug(
            { packageFile, depName },
            'Lock file update cannot be verified on the existing branch, so will rebase first',
          );
          return getUpdatedPackageFiles({
            ...config,
            reuseExistingBranch: false,
          });
        }
        if (!updatedFileContents[packageFile]) {
          nonUpdatedFileContents[packageFile] = packageFileContent!;
        }
      }
    } else {
      const updateDependency = get(manager, 'updateDependency');
      if (!updateDependency) {
        const res = await doAutoReplace(
          upgrade,
          packageFileContent!,
          reuseExistingBranch,
          firstUpdate,
        );
        firstUpdate = false;
        if (res) {
          recordPendingVersionBump(pendingBumps, packageFile, upgrade, res);
          if (res === packageFileContent) {
            logger.debug({ packageFile, depName }, 'No content changed');
          } else {
            logger.debug({ packageFile, depName }, 'Contents updated');
            updatedFileContents[packageFile] = res;
            delete nonUpdatedFileContents[packageFile];
          }
          continue;
        } else if (reuseExistingBranch) {
          return getUpdatedPackageFiles({
            ...config,
            reuseExistingBranch: false,
          });
        }
        logger.error({ packageFile, depName }, 'Could not autoReplace');
        throw new Error(WORKER_FILE_UPDATE_FAILED);
      }
      const result = await updateDependency({
        packageFile,
        fileContent: packageFileContent!,
        upgrade,
      });
      const { content, updatedOutOfBand } = isObject(result)
        ? result
        : { content: result, updatedOutOfBand: false };
      if (!content) {
        if (reuseExistingBranch) {
          logger.debug(
            { packageFile, depName },
            'Rebasing branch after error updating content',
          );
          return getUpdatedPackageFiles({
            ...config,
            reuseExistingBranch: false,
          });
        }
        logger.debug(
          { existingContent: packageFileContent, config: upgrade },
          'Error updating file',
        );
        throw new Error(WORKER_FILE_UPDATE_FAILED);
      }
      recordPendingVersionBump(pendingBumps, packageFile, upgrade, content);
      if (content !== packageFileContent) {
        if (reuseExistingBranch) {
          // This ensure it's always 1 commit from Renovate
          logger.debug(
            { packageFile, depName },
            'Need to update package file so will rebase first',
          );
          return getUpdatedPackageFiles({
            ...config,
            reuseExistingBranch: false,
          });
        }
        logger.debug(
          `Updating ${depName} in ${coerceString(packageFile, lockFile)}`,
        );
        updatedFileContents[packageFile] = content;
        delete nonUpdatedFileContents[packageFile];
      } else if (updatedOutOfBand) {
        updatedFileContents[packageFile] = content;
        delete nonUpdatedFileContents[packageFile];
      }
    }
  }
  const shouldRebase = await applyPendingVersionBumps(
    pendingBumps,
    updatedFileContents,
    nonUpdatedFileContents,
    reuseExistingBranch,
  );
  if (shouldRebase) {
    return getUpdatedPackageFiles({
      ...config,
      reuseExistingBranch: false,
    });
  }
  const updatedPackageFiles: FileAddition[] = Object.keys(
    updatedFileContents,
  ).map((name) => ({
    type: 'addition',
    path: name,
    contents: updatedFileContents[name],
  }));
  const updatedArtifacts: FileChange[] = [];
  const artifactErrors: ArtifactError[] = [];
  const artifactNotices: ArtifactNotice[] = [];
  if (isNonEmptyArray(updatedPackageFiles)) {
    logger.debug('updateArtifacts for updatedPackageFiles');
    const updatedPackageFileManagers = getManagersForPackageFiles(
      updatedPackageFiles,
      managerPackageFiles,
    );
    for (const manager of updatedPackageFileManagers) {
      const packageFilesForManager = getPackageFilesForManager(
        updatedPackageFiles,
        managerPackageFiles[manager],
      );
      sortPackageFiles(config, manager, packageFilesForManager);
      for (const packageFile of packageFilesForManager) {
        const updatedDeps = packageFileUpdatedDeps[packageFile.path];
        const results = await managerUpdateArtifacts(manager, {
          packageFileName: packageFile.path,
          updatedDeps,
          // TODO #22198
          newPackageFileContent: packageFile.contents!.toString(),
          newLockFileContent: getUpdatedLockFileContent(
            updatedDeps,
            updatedFileContents,
          ),
          config: patchConfigForArtifactsUpdate(
            config,
            manager,
            packageFile.path,
          ),
        });
        if (manager === 'mise') {
          const removedLockFiles = removeUnrefreshedLockfileOnlyChanges(
            updatedPackageFiles,
            updatedDeps,
            results,
          );
          reportUnrefreshedLockfileOnlyChanges(
            removedLockFiles,
            results,
            artifactErrors,
          );
          removeSupersededLockFileChanges(
            updatedPackageFiles,
            updatedDeps,
            results,
          );
        }
        processUpdateArtifactResults(
          results,
          updatedArtifacts,
          artifactErrors,
          artifactNotices,
        );
        if (isNonEmptyArray(results)) {
          await checkForPendingVersions(
            manager,
            packageFile.path,
            packageFile.contents!.toString(),
            updatedDeps,
            artifactErrors,
            config,
          );
        }
      }
    }
  }
  const nonUpdatedPackageFiles: FileAddition[] = Object.keys(
    nonUpdatedFileContents,
  ).map((name) => ({
    type: 'addition',
    path: name,
    contents: nonUpdatedFileContents[name],
  }));
  if (isNonEmptyArray(nonUpdatedPackageFiles)) {
    logger.debug('updateArtifacts for nonUpdatedPackageFiles');
    const nonUpdatedPackageFileManagers = getManagersForPackageFiles(
      nonUpdatedPackageFiles,
      managerPackageFiles,
    );
    for (const manager of nonUpdatedPackageFileManagers) {
      const packageFilesForManager = getPackageFilesForManager(
        nonUpdatedPackageFiles,
        managerPackageFiles[manager],
      );
      sortPackageFiles(config, manager, packageFilesForManager);
      for (const packageFile of packageFilesForManager) {
        const updatedDeps = packageFileUpdatedDeps[packageFile.path];
        const results = await managerUpdateArtifacts(manager, {
          packageFileName: packageFile.path,
          updatedDeps,
          // TODO #22198
          newPackageFileContent: packageFile.contents!.toString(),
          newLockFileContent: getUpdatedLockFileContent(
            updatedDeps,
            updatedFileContents,
          ),
          config: patchConfigForArtifactsUpdate(
            config,
            manager,
            packageFile.path,
          ),
        });
        processUpdateArtifactResults(
          results,
          updatedArtifacts,
          artifactErrors,
          artifactNotices,
        );
        if (isNonEmptyArray(results)) {
          updatedPackageFiles.push(packageFile);
          await checkForPendingVersions(
            manager,
            packageFile.path,
            packageFile.contents!.toString(),
            updatedDeps,
            artifactErrors,
            config,
          );
        }
      }
    }
  }
  if (!reuseExistingBranch) {
    const lockFileMaintenancePackageFiles: FilePath[] =
      lockFileMaintenanceFiles.map((name) => ({
        path: name,
      }));
    // Only perform lock file maintenance if it's a fresh commit
    if (isNonEmptyArray(lockFileMaintenanceFiles)) {
      logger.debug('updateArtifacts for lockFileMaintenanceFiles');
      const lockFileMaintenanceManagers = getManagersForPackageFiles(
        lockFileMaintenancePackageFiles,
        managerPackageFiles,
      );
      for (const manager of lockFileMaintenanceManagers) {
        const packageFilesForManager = getPackageFilesForManager(
          lockFileMaintenancePackageFiles,
          managerPackageFiles[manager],
        );
        sortPackageFiles(config, manager, packageFilesForManager);
        for (const packageFile of packageFilesForManager) {
          let contents: string | null | undefined =
            updatedFileContents[packageFile.path];
          if (!contents) {
            contents = await getFile(packageFile.path, config.baseBranch);
          }
          const results = await managerUpdateArtifacts(manager, {
            packageFileName: packageFile.path,
            updatedDeps: [],
            newPackageFileContent: contents!,
            config: patchConfigForArtifactsUpdate(
              config,
              manager,
              packageFile.path,
            ),
          });
          processUpdateArtifactResults(
            results,
            updatedArtifacts,
            artifactErrors,
            artifactNotices,
          );
        }
      }
    }
  }
  return {
    reuseExistingBranch, // Need to overwrite original config
    updatedPackageFiles,
    updatedArtifacts,
    artifactErrors,
    artifactNotices,
  };
}

// workaround, see #27319
function patchConfigForArtifactsUpdate(
  config: BranchConfig,
  manager: string,
  packageFileName: string,
): UpdateArtifactsConfig {
  // drop any lockFiles that happen to be defined on the branch config
  const updatedConfig = { ...config };
  delete updatedConfig.lockFiles;
  if (isNonEmptyArray(updatedConfig.packageFiles?.[manager])) {
    const managerPackageFiles: PackageFile[] =
      updatedConfig.packageFiles?.[manager];
    const packageFile = managerPackageFiles.find(
      (p) => p.packageFile === packageFileName,
    );
    if (packageFile && isNonEmptyArray(packageFile.lockFiles)) {
      updatedConfig.lockFiles = packageFile.lockFiles;
    }
  }
  return updatedConfig;
}

async function managerUpdateArtifacts(
  manager: string,
  updateArtifact: UpdateArtifact,
): Promise<UpdateArtifactsResult[] | null> {
  const updateArtifacts = get(manager, 'updateArtifacts');
  if (!updateArtifacts) {
    return null;
  }

  if (updateArtifact.config.skipArtifactsUpdate) {
    logger.debug(
      { manager, packageFileName: updateArtifact.packageFileName },
      'Skipping artifact update',
    );
    return null;
  }

  return await updateArtifacts(updateArtifact);
}

function processUpdateArtifactResults(
  results: UpdateArtifactsResult[] | null,
  updatedArtifacts: FileChange[],
  artifactErrors: ArtifactError[],
  artifactNotices: ArtifactNotice[],
): void {
  if (isNonEmptyArray(results)) {
    // several updateArtifacts() calls can return the same file, keep only the latest call's
    // changes, which may be a deletion followed by an addition of the same path (e.g. a symlink)
    const seenPaths = new Set<string>();
    for (const res of results) {
      const { file, notice, artifactError } = res;
      if (file) {
        const existingIndex = seenPaths.has(file.path)
          ? -1
          : updatedArtifacts.findIndex(
              (artifact) => artifact.path === file.path,
            );
        seenPaths.add(file.path);
        if (existingIndex === -1) {
          updatedArtifacts.push(file);
        } else {
          updatedArtifacts[existingIndex] = file;
          for (let i = updatedArtifacts.length - 1; i > existingIndex; i--) {
            if (updatedArtifacts[i].path === file.path) {
              updatedArtifacts.splice(i, 1);
            }
          }
        }
      }

      if (artifactError) {
        artifactErrors.push(artifactError);
      }

      if (notice) {
        artifactNotices.push(notice);
      }
    }
  }
}

/**
 * When using Minimum Release Age, and a package manager that doesn't support being told an explicit version to update to (#41624) it is possible that an artifact update leads to a different version of a dependency being used compared to what Renovate is expecting.
 *
 * We should report these cases more explicitly with an Artifact Error, to allow the reviewers to decide what to do with the changes.
 */
async function checkForPendingVersions(
  manager: string,
  packageFileName: string,
  packageFileContent: string,
  updatedDeps: BranchUpgradeConfig[],
  artifactErrors: ArtifactError[],
  config: BranchConfig,
): Promise<void> {
  const depNameToUpgradeInfo = new Map<
    string,
    {
      pendingVersions: Set<string>;
      newVersion: string | undefined;
    }
  >();
  for (const dep of updatedDeps) {
    if (dep.depName && isNonEmptyArray(dep.pendingVersions)) {
      depNameToUpgradeInfo.set(dep.depName, {
        pendingVersions: new Set(dep.pendingVersions),
        newVersion: dep.newVersion,
      });
    }
  }
  if (!depNameToUpgradeInfo.size) {
    return;
  }

  const extracted = await extractPackageFile(
    manager,
    packageFileContent,
    packageFileName,
    config,
  );
  if (!extracted) {
    logger.warn(
      { packageFile: packageFileName, manager },
      'Could not re-extract the packageFile after updating it',
    );
    return;
  }

  for (const dep of extracted.deps) {
    // the re-extracted deps have not been through the extract phase, so their names need normalizing before they can be matched against the upgrades
    normalizeDepNames(dep);
    const { depName } = dep;
    // shouldn't ever happen
    if (!depName) {
      logger.error(
        {
          packageFile: packageFileName,
          manager,
          branchName: config.branchName,
          depName: dep.depName,
        },
        'No depName found after updating package file',
      );
      throw new Error(WORKER_FILE_UPDATE_FAILED);
    }

    const upgradeInfo = depNameToUpgradeInfo.get(depName);
    if (!upgradeInfo) {
      continue;
    }
    const resolvedVersion =
      dep.lockedVersion ??
      dep.newVersion ??
      dep.currentVersion ??
      dep.currentValue;
    if (!resolvedVersion) {
      logger.warn(
        {
          packageFile: packageFileName,
          manager,
          branchName: config.branchName,
          depName,
        },
        'Could not determine resolved version after updating package file; skipping pending-version check',
      );
      continue;
    }

    if (resolvedVersion && upgradeInfo.pendingVersions.has(resolvedVersion)) {
      const expectedVersion = upgradeInfo.newVersion;
      /* v8 ignore next if -- should not happen */
      if (!expectedVersion) {
        logger.error(
          {
            packageFile: packageFileName,
            manager,
            branchName: config.branchName,
            depName,
            newVersion: resolvedVersion,
            expectedVersion,
          },
          'No expectedVersion found after updating package file',
        );
        continue;
      }

      if (config.minimumReleaseAgeBehaviour === 'timestamp-optional') {
        logger.once.warn(
          {
            packageFileName,
            depName,
            expectedVersion,
            resolvedVersion,
          },
          "Artifact error would be reported due to a pending version in use which hasn't passed Minimum Release Age, but as we're running with minimumReleaseAgeBehaviour=timestamp-optional, proceeding. See debug logs for more information",
        );
        continue;
      }

      logger.debug(
        {
          packageFileName,
          depName,
          expectedVersion,
          resolvedVersion,
        },
        'Artifact update introduced a pending version',
      );
      let stderr = `Artifact update for ${depName} resolved to version ${resolvedVersion}, which is a pending version that has not yet passed the Minimum Release Age threshold.`;
      stderr += `\nRenovate was attempting to update to ${expectedVersion}`;
      stderr += `\nThis is (likely) not a bug in Renovate, but due to the way your project pins dependencies, _and_ how Renovate calls your package manager to update them.\nUntil Renovate supports specifying an exact update to your package manager (https://github.com/renovatebot/renovate/issues/41624), it is recommended to directly pin your dependencies (with \`rangeStrategy=pin\` for apps, or \`rangeStrategy=widen\` for libraries)\nSee also: ${GlobalConfig.get('productLinks').documentation}dependency-pinning/`;

      artifactErrors.push({
        fileName: packageFileName,
        stderr,
      });
    }
  }
}
