import { isEmptyArray } from '@sindresorhus/is';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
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
  logger.debug(`nub.updateArtifacts(${packageFileName})`);
  const { isLockFileMaintenance } = config;

  if (isEmptyArray(updatedDeps) && !isLockFileMaintenance) {
    logger.debug('No updated nub deps - returning null');
    return null;
  }

  // Find the first nub dependency in order to handle mixed manager updates,
  // eventually falling back to the first lock file from config.
  const lockFileName =
    updatedDeps.find((dep) => dep.manager === 'nub')?.lockFiles?.[0] ??
    config.lockFiles?.[0];

  if (!lockFileName) {
    logger.debug(`nub: No lock file found`);
    return null;
  }

  const oldLockFileContent = await readLocalFile(lockFileName);
  if (!oldLockFileContent) {
    logger.debug(`No ${lockFileName} found`);
    return null;
  }

  const pkgFileDir = upath.dirname(packageFileName);
  const { additionalNpmrcContent } = processHostRules();

  try {
    return await withNpmrcHostRules(
      pkgFileDir,
      additionalNpmrcContent,
      async () => {
        // `--lockfile-only` refreshes nub.lock without linking node_modules.
        // `--no-frozen-lockfile` re-resolves the bumped manifest: nub defaults
        // to a frozen lockfile under CI, which would otherwise reject the drift
        // between the updated package.json and the pre-update lockfile.
        // `--minimum-release-age=0` lets the rewrite use the version Renovate
        // already selected, including versions still inside nub's 24-hour gate.
        let cmd =
          'nub install --lockfile-only --no-frozen-lockfile --minimum-release-age=0';

        if (!GlobalConfig.get('allowScripts') || config.ignoreScripts) {
          cmd += ' --ignore-scripts';
        }

        const execOptions: ExecOptions = {
          cwdFile: lockFileName,
          docker: {},
          toolConstraints: [
            {
              toolName: 'nub',
              constraint: await resolveToolConstraint(config, 'nub'),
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
    );
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.warn({ lockfile: lockFileName, err }, `Failed to update lock file`);
    return artifactErrorResult(lockFileName, err);
  }
}
