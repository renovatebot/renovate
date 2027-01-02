import { isArray, isPlainObject, isString } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import {
  getParentDir,
  getSiblingFileName,
  readLocalFile,
} from '../../../util/fs/index.ts';

import { extractCatalogDeps } from '../npm/extract/common/catalogs.ts';
import { extractPackageJson } from '../npm/extract/common/package-file.ts';
import type { NpmPackage } from '../npm/extract/types.ts';
import { resolveNpmrc } from '../npm/npmrc.ts';
import type { NpmManagerData } from '../npm/types.ts';
import type { ExtractConfig, NpmrcPackageFile } from '../types.ts';
import { NubCatalogs } from './schema.ts';
import { filesMatchingWorkspaces } from './utils.ts';

function matchesFileName(fileNameWithPath: string, fileName: string): boolean {
  return (
    fileNameWithPath === fileName || fileNameWithPath.endsWith(`/${fileName}`)
  );
}

interface ProcessResult {
  packageFileResult: NpmrcPackageFile<NpmManagerData>;
  packageJson: NpmPackage;
}

async function processPackageFile(
  packageFile: string,
  config: ExtractConfig,
): Promise<ProcessResult | null> {
  const fileContent = await readLocalFile(packageFile, 'utf8');
  if (!fileContent) {
    logger.debug({ fileName: packageFile }, 'Could not read file content');
    return null;
  }
  let packageJson: NpmPackage;
  try {
    packageJson = JSON.parse(fileContent);
  } catch (err) {
    logger.debug({ err }, 'Error parsing package.json');
    return null;
  }
  const result = extractPackageJson(packageJson, packageFile);
  if (!result) {
    logger.debug({ packageFile }, 'No dependencies found');
    return null;
  }

  const { npmrc, npmrcFileName, repoNpmrc } = await resolveNpmrc(
    packageFile,
    config,
  );

  return {
    packageFileResult: {
      ...result,
      packageFile,
      ...(isString(npmrc) && { npmrc }),
      managerData: {
        ...result.managerData,
        // store npmrc file name so that a repository `.npmrc` which is not cached is read from disk again
        npmrcFileName,
        // stored instead of `npmrc` in the repository cache, from which `npmrc` is rebuilt
        ...(repoNpmrc && { repoNpmrc }),
      },
    },
    packageJson,
  };
}

export async function extractAllPackageFiles(
  config: ExtractConfig,
  matchedFiles: string[],
): Promise<NpmrcPackageFile<NpmManagerData>[]> {
  const packageFiles: NpmrcPackageFile<NpmManagerData>[] = [];
  const allLockFiles = matchedFiles.filter((file) =>
    matchesFileName(file, 'nub.lock'),
  );
  if (allLockFiles.length === 0) {
    logger.debug('No nub lockfiles found');
    return packageFiles;
  }
  const allPackageJson = matchedFiles.filter((file) =>
    matchesFileName(file, 'package.json'),
  );
  for (const lockFile of allLockFiles) {
    const packageFile = getSiblingFileName(lockFile, 'package.json');
    const processResult = await processPackageFile(packageFile, config);
    if (processResult) {
      const { packageFileResult: res, packageJson } = processResult;
      const catalogs = NubCatalogs.parse(packageJson);
      res.deps.push(...extractCatalogDeps(catalogs, 'nub'));
      packageFiles.push({ ...res, lockFiles: [lockFile] });
    }
    // Check if package.json contains workspaces
    let workspaces = processResult?.packageFileResult?.managerData?.workspaces;

    // nub also accepts the object form `workspaces: { packages: [...] }`.
    // isPlainObject (not `typeof === 'object'`) also rejects null, which would
    // otherwise throw on the `'packages' in workspaces` check.
    if (isPlainObject(workspaces) && 'packages' in workspaces) {
      workspaces = workspaces.packages;
    }

    if (!isArray(workspaces, isString)) {
      continue;
    }

    logger.debug(`Found nub workspaces in ${packageFile}`);
    const pwd = getParentDir(packageFile);
    const workspacePackageFiles = filesMatchingWorkspaces(
      pwd,
      allPackageJson,
      workspaces,
    );
    if (workspacePackageFiles.length) {
      logger.debug({ workspacePackageFiles }, 'Found nub workspace files');
      for (const workspaceFile of workspacePackageFiles) {
        const workspaceResult = await processPackageFile(workspaceFile, config);
        if (workspaceResult) {
          packageFiles.push({
            ...workspaceResult.packageFileResult,
            lockFiles: [lockFile],
          });
        }
      }
    }
  }

  return packageFiles;
}
