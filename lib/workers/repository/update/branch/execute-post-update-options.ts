import { isNonEmptyArray, isString } from '@sindresorhus/is';
import upath from 'upath';

import { logger } from '../../../../logger/index.ts';
import { executeGoModTidy } from '../../../../modules/manager/gomod/post-update/tidy.ts';
import { coerceArray } from '../../../../util/array.ts';
import { localPathIsFile, writeLocalFile } from '../../../../util/fs/index.ts';
import type { FileChange } from '../../../../util/git/types.ts';
import type { BranchConfig } from '../../../types.ts';

export interface PostUpdateOptionsExecutionResult {
  updatedArtifacts: FileChange[];
  artifactErrors: NonNullable<BranchConfig['artifactErrors']>;
}

async function writeUpdatedFiles(files: FileChange[]): Promise<void> {
  for (const file of files) {
    if (file.type !== 'addition' || file.isSymlink) {
      continue;
    }

    const canWriteFile = await localPathIsFile(file.path);

    if (!canWriteFile) {
      continue;
    }

    let contents: Buffer | null;

    if (isString(file.contents)) {
      contents = Buffer.from(file.contents);
    } else {
      contents = file.contents;
    }

    await writeLocalFile(file.path, contents!);
  }
}

function mergeFileChanges(
  existingFiles: FileChange[],
  newFiles: FileChange[],
): FileChange[] {
  const result = [...existingFiles];

  for (const file of newFiles) {
    const existingIndex = result.findIndex(
      (existing) => existing.path === file.path,
    );

    if (existingIndex === -1) {
      result.push(file);
    } else {
      result[existingIndex] = file;
    }
  }

  return result;
}

function isGoFilePath(filePath: string): boolean {
  const baseName = upath.basename(filePath);
  return (
    baseName === 'go.mod' ||
    baseName === 'go.sum' ||
    baseName === 'go.work' ||
    baseName === 'go.work.sum' ||
    filePath.endsWith('.mod')
  );
}

export default async function executePostUpdateOptions(
  config: BranchConfig,
): Promise<PostUpdateOptionsExecutionResult | null> {
  const hasChangedFiles =
    isNonEmptyArray(config.updatedPackageFiles) ||
    isNonEmptyArray(config.updatedArtifacts);

  if (!hasChangedFiles) {
    logger.debug('No changes to package files, skipping post-update options');
    return null;
  }

  const options = coerceArray(config.postUpdateOptions);

  const supportedOptions = [
    'gomodTidy',
    'gomodTidy1.17',
    'gomodTidyE',
    'gomodTidyAll',
    'gomodUpdateImportPaths',
  ];

  const hasSupportedOptions = options.some((option) =>
    supportedOptions.includes(option),
  );

  if (!hasSupportedOptions) {
    return null;
  }

  const updatedFiles = [
    ...coerceArray(config.updatedPackageFiles),
    ...coerceArray(config.updatedArtifacts),
  ];

  const hasGoUpgrade = coerceArray(config.upgrades).some((upgrade) => {
    if (upgrade.manager === 'gomod') {
      return true;
    }

    if (!isString(upgrade.packageFile)) {
      return false;
    }

    return isGoFilePath(upgrade.packageFile);
  });
  const hasGoFileChange = updatedFiles.some((file) => isGoFilePath(file.path));
  const hasGoModuleChanges =
    config.manager === 'gomod' || hasGoUpgrade || hasGoFileChange;

  if (!hasGoModuleChanges) {
    logger.debug(
      'No applicable Go module changes, skipping post-update options',
    );
    return null;
  }

  logger.debug({ options }, 'Executing post-update options');

  await writeUpdatedFiles(updatedFiles);

  const result = await executeGoModTidy(config);

  if (!result) {
    return null;
  }

  const hasResultChanges =
    result.updatedArtifacts.length > 0 || result.artifactErrors.length > 0;
  if (!hasResultChanges) {
    return null;
  }

  return {
    updatedArtifacts: mergeFileChanges(
      coerceArray(config.updatedArtifacts),
      coerceArray(result.updatedArtifacts),
    ),
    artifactErrors: [
      ...coerceArray(config.artifactErrors),
      ...coerceArray(result.artifactErrors),
    ],
  };
}
