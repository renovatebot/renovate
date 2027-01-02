import { GlobalConfig } from '../../../../config/global.ts';
import { logger } from '../../../../logger/index.ts';
import { platform } from '../../../../modules/platform/index.ts';
import { localPathIsFile, writeLocalFile } from '../../../../util/fs/index.ts';
import type { FileChange } from '../../../../util/git/types.ts';
import type { BranchConfig } from '../../../types.ts';

export async function setArtifactErrorStatus(
  config: BranchConfig,
): Promise<void> {
  const mode = config.statusCheckWhen?.artifactError ?? 'failed';
  const hasErrors = !!config.artifactErrors?.length;

  if (mode === 'never') {
    if (hasErrors) {
      logger.debug(
        'statusCheckWhen.artifactError is set to "never", skipping artifacts status check.',
      );
    }
    return;
  }

  if (mode === 'failed' && !hasErrors) {
    // default behavior: only set status when there are errors
    return;
  }

  const context = config.statusCheckNames?.artifactError;
  if (!context) {
    logger.debug(
      'Status check is null or an empty string, skipping status check addition.',
    );
    return;
  }

  const state = hasErrors ? 'red' : 'green';
  const description = hasErrors
    ? 'Artifact file update failure'
    : 'Artifact file update success';
  const existingState = await platform.getBranchStatusCheck(
    config.branchName,
    context,
  );

  // Check if state needs setting
  if (existingState !== state) {
    logger.debug(`Updating status check state to ${state}`);
    if (GlobalConfig.get('dryRun')) {
      logger.info(`DRY-RUN: Would set branch status in ${config.branchName}`);
    } else {
      await platform.setBranchStatus({
        branchName: config.branchName,
        context,
        description,
        state,
      });
    }
  }
}

/** Make pending package and artifact edits visible to post-update tools. */
export async function writeUpdatedFiles(files: FileChange[]): Promise<void> {
  for (const file of files) {
    const canWriteFile = await localPathIsFile(file.path);
    if (
      file.type === 'addition' &&
      !file.isSymlink &&
      file.contents !== null &&
      canWriteFile
    ) {
      await writeLocalFile(file.path, file.contents);
    }
  }
}
