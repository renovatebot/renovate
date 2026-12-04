import { isEmptyArray } from '@sindresorhus/is';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
import { applyConfigNpmrc, resolveNpmrc } from '../npm/npmrc.ts';
import { processHostRules } from '../npm/post-update/rules.ts';
import { withNpmrcHostRules } from '../npm/utils.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import {
  artifactErrorResult,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';

export async function updateArtifacts(
  updateArtifact: UpdateArtifact,
): Promise<UpdateArtifactsResult[] | null> {
  const { packageFileName, updatedDeps, newPackageFileContent, config } =
    updateArtifact;
  logger.debug(`bun.updateArtifacts(${packageFileName})`);
  const { isLockFileMaintenance } = config;

  if (isEmptyArray(updatedDeps) && !isLockFileMaintenance) {
    logger.debug('No updated bun deps - returning null');
    return null;
  }

  // Find the first bun dependency in order to handle mixed manager updates,
  // eventually falling back to the first lock file from config.
  const lockFileName =
    updatedDeps.find((dep) => dep.manager === 'bun')?.lockFiles?.[0] ??
    config.lockFiles?.[0];

  if (!lockFileName) {
    logger.debug(`bun: No lock file found`);
    return null;
  }

  const oldLockFileContent = await readLocalFile(lockFileName);
  if (!oldLockFileContent) {
    logger.debug(`No ${lockFileName} found`);
    return null;
  }

  const lockFileDir = upath.dirname(lockFileName);
  const { npmrc, npmrcFileName } = await resolveNpmrc(lockFileName, config);
  // A repository .npmrc outside the lockfile directory is not copied beside it, but the configured npmrc still applies.
  const isLockFileNpmrc =
    !npmrcFileName || npmrcFileName === upath.join(lockFileDir, '.npmrc');
  const baseNpmrcContent = isLockFileNpmrc
    ? npmrc
    : applyConfigNpmrc(config, undefined);
  const { additionalNpmrcContent } = processHostRules();

  try {
    return await withNpmrcHostRules(
      lockFileDir,
      additionalNpmrcContent,
      async () => {
        let cmd = 'bun install';

        if (!GlobalConfig.get('allowScripts') || config.ignoreScripts) {
          cmd += ' --ignore-scripts';
        }

        const execOptions: ExecOptions = {
          cwdFile: lockFileName,
          docker: {},
          toolConstraints: [
            {
              toolName: 'bun',
              constraint: await resolveToolConstraint(config, 'bun'),
            },
          ],
        };

        return await updateLockFile({
          lockFileName,
          existingLockFileContent: oldLockFileContent,
          packageFile: {
            path: packageFileName,
            contents: newPackageFileContent,
          },
          deleteLockFile: isLockFileMaintenance,
          run: () => exec(cmd, execOptions),
        });
      },
      baseNpmrcContent,
    );
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.warn({ lockfile: lockFileName, err }, `Failed to update lock file`);
    return artifactErrorResult(lockFileName, err);
  }
}
