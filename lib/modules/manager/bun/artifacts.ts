import { isEmptyArray, isString } from '@sindresorhus/is';
import upath from 'upath';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import { readLocalFile } from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import { applyConfigNpmrc, sanitizeRepoNpmrc } from '../npm/npmrc.ts';
import { processHostRules } from '../npm/post-update/rules.ts';
import type { NpmrcConfig } from '../npm/types.ts';
import { withNpmrcHostRules } from '../npm/utils.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import {
  artifactErrorResult,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';

/**
 * Returns the `npmrc` and `npmrcMerge` of the repository and bun manager config, from a bun upgrade of the branch, which every artifact update of bun has: a grouped branch takes its config from the upgrade of another manager.
 *
 * Bun installs every dependency of the lockfile at once, so an `npmrc` that a package rule, update type, `lockFileMaintenance` or `group` sets for some of them does not apply.
 */
function getConfiguredNpmrc({
  config,
  updatedDeps,
}: UpdateArtifact): NpmrcConfig {
  const bunUpgrade =
    updatedDeps.find((dep) => dep.manager === 'bun') ??
    coerceArray(config.upgrades).find((upgrade) => upgrade.manager === 'bun');
  return {
    // A configured npmrc may separate its lines with a literal `\n`, as the npm datasource accepts.
    npmrc: bunUpgrade?.configuredNpmrc?.replace(regEx(/\\n/g), '\n'),
    npmrcMerge: bunUpgrade?.configuredNpmrcMerge,
  };
}

/**
 * Returns the configured npmrc combined with the sanitized `.npmrc` in `lockFileDir`, or alone when there is none.
 */
function combineNpmrc(
  configuredNpmrc: NpmrcConfig,
  lockFileDir: string,
  lockFileNpmrc: string | null,
): string | undefined {
  return applyConfigNpmrc(
    configuredNpmrc,
    isString(lockFileNpmrc)
      ? sanitizeRepoNpmrc(lockFileNpmrc, upath.join(lockFileDir, '.npmrc'))
      : undefined,
  );
}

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
  const configuredNpmrc = getConfiguredNpmrc(updateArtifact);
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
      // The branch config's npmrc was resolved for one of its package files, so only the configured npmrc is combined with the .npmrc beside the lockfile, where bun install runs.
      (lockFileNpmrc) =>
        combineNpmrc(configuredNpmrc, lockFileDir, lockFileNpmrc),
    );
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.warn({ lockfile: lockFileName, err }, `Failed to update lock file`);
    return artifactErrorResult(lockFileName, err);
  }
}
