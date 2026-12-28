import { isEmptyArray } from '@sindresorhus/is';
import { weave } from 'jsonc-weaver';
import semver from 'semver';
import { quote } from 'shlex';
import upath from 'upath';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import { readLocalFile, writeLocalFile } from '../../../util/fs/index.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { processHostRules } from '../npm/post-update/rules.ts';
import { withNpmrcHostRules } from '../npm/utils.ts';
import type {
  UpdateArtifact,
  UpdateArtifactsResult,
  Upgrade,
} from '../types.ts';
import {
  artifactError,
  artifactErrorResult,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';
import { DenoLock } from './schema.ts';
import type { DenoManagerData } from './types.ts';

function cleanLockFile(
  previous: Buffer,
  content: string,
  updates: Upgrade[],
): string {
  const before = DenoLock.parse(previous.toString());
  const after = DenoLock.parse(content);
  const lock: { specifiers: Record<string, string> } = JSON.parse(content);

  for (const { depName, currentValue, newVersion } of updates) {
    const prefix = `npm:${depName}@`;
    // Deno normalizes ranges (e.g. ^1.0.0 to 1). An exact root or a
    // different, overlapping range must not count as a successful update.
    const range = semver.validRange(currentValue);
    const key = Object.keys(before.lockedVersions).find(
      (key) =>
        key.startsWith(prefix) &&
        semver.validRange(key.slice(prefix.length)) === range,
    );
    if (!range || !key || after.lockedVersions[key] !== newVersion) {
      throw new Error(`Deno did not resolve ${depName} to ${newVersion}`);
    }

    // --no-save adds an exact root. Keeping it would retain the old
    // dependency tree on the next update.
    const target = prefix + newVersion;
    if (!before.lockedVersions[target]) {
      delete lock.specifiers[target];
    }
  }
  return weave(content, lock);
}

function supportsNoSave(constraint: string | undefined): boolean {
  if (!constraint || constraint === 'latest') {
    return true;
  }
  // Deno before 2.9.3 does not support --no-save.
  return (
    semver.validRange(constraint) !== null &&
    semver.subset(constraint, '>=2.9.3')
  );
}

export async function updateArtifacts(
  updateArtifact: UpdateArtifact<DenoManagerData>,
): Promise<UpdateArtifactsResult[] | null> {
  const { packageFileName, updatedDeps, newPackageFileContent, config } =
    updateArtifact;
  logger.debug(`deno.updateArtifacts(${packageFileName})`);
  const { isLockFileMaintenance } = config;

  if (isEmptyArray(updatedDeps) && !isLockFileMaintenance) {
    logger.debug('No updated deno deps - returning null');
    return null;
  }

  // falling back for lockFileMaintenance
  const lockFileName = updatedDeps[0]?.lockFiles?.[0] ?? config.lockFiles?.[0];

  if (!lockFileName) {
    logger.debug('No lock file found. Skipping artifact update.');
    return null;
  }

  const oldLockFileContent = await readLocalFile(lockFileName);
  if (!oldLockFileContent) {
    logger.debug(`Failed to read ${lockFileName}. Skipping artifact update.`);
    return [artifactError(lockFileName, `Failed to read "${lockFileName}"`)];
  }

  for (const updateDep of updatedDeps) {
    if (
      updateDep.depType === 'tasks' ||
      updateDep.depType === 'tasks.command'
    ) {
      logger.warn(
        {
          depType: updateDep.depType,
          depName: updateDep.depName,
          lockFileName,
        },
        "Dependency can't be updated with a lock file",
      );
      return [
        artifactError(
          lockFileName,
          `depType: "${updateDep.depType}", depName: "${updateDep.depName}" can't be updated with a lock file: "${lockFileName}"`,
        ),
      ];
    }
  }

  const pkgFileDir = upath.dirname(packageFileName);
  const { additionalNpmrcContent } = processHostRules();

  try {
    return await withNpmrcHostRules(
      pkgFileDir,
      additionalNpmrcContent,
      async () => {
        // run from its referred deno.json/deno.jsonc location if import map is used
        const importMapReferrerDep = updatedDeps.find(
          (dep) => dep.managerData?.importMapReferrer,
        );
        const cwdFile =
          importMapReferrerDep?.managerData?.importMapReferrer ??
          packageFileName;

        const constraint = await resolveToolConstraint(config, 'deno');
        const execOptions: ExecOptions = {
          cwdFile,
          docker: {},
          toolConstraints: [
            {
              toolName: 'deno',
              constraint,
            },
          ],
        };

        // "deno install" don't execute lifecycle scripts of package.json by default
        // https://docs.deno.com/runtime/reference/cli/install/#native-node.js-addons
        // deno.json(c) could have the `lock.frozen` field
        // we should always override the `frozen` flag due to if it would be specified true
        let command = 'deno install --frozen=false';

        // defaults as per https://docs.deno.com/runtime/fundamentals/security/#importing-from-the-web
        const defaultImportHosts = [
          'deno.land:443',
          'esm.sh:443',
          'jsr.io:443',
          'cdn.jsdelivr.net:443',
          'raw.githubusercontent.com:443',
          'gist.githubusercontent.com:443',
        ];
        const additionalImportHosts = hostRules
          .findAll({ hostType: 'npm' })
          .filter((rule) => rule.resolvedHost)
          .map((rule) => rule.resolvedHost);

        if (additionalImportHosts.length > 0) {
          // combine default and additional import hosts, removing duplicates
          const importHosts = [
            ...new Set([...defaultImportHosts, ...additionalImportHosts]),
          ].join(',');

          command += ` --allow-import=${quote(importHosts)}`;
        }

        // TODO: appending `--lockfile-only` is better to reduce disk usage
        // https://docs.deno.com/runtime/reference/cli/install/#options-lockfile-only
        return await updateLockFile({
          lockFileName,
          existingLockFileContent: oldLockFileContent,
          packageFile: {
            path: packageFileName,
            contents: newPackageFileContent,
          },
          deleteLockFile: isLockFileMaintenance,
          run: async () => {
            const lockUpdates = updatedDeps.filter(
              (dep) =>
                dep.isLockfileUpdate &&
                dep.datasource === 'npm' &&
                dep.depName &&
                dep.newVersion,
            );
            if (!lockUpdates.length || !supportsNoSave(constraint)) {
              return exec(command, execOptions);
            }

            // A plain install keeps compatible locked versions. deno update
            // --lockfile-only can select a newer release than Renovate allowed.
            const targets = lockUpdates.map((dep) =>
              quote(`npm:${dep.depName}@${dep.newVersion}`),
            );
            try {
              await exec(
                `${command} --no-save --lockfile-only ${targets.join(' ')}`,
                execOptions,
              );
              const content = await readLocalFile(lockFileName, 'utf8');
              if (!content) {
                throw new Error(`Failed to read "${lockFileName}"`);
              }
              await writeLocalFile(
                lockFileName,
                cleanLockFile(oldLockFileContent, content, lockUpdates),
              );
            } catch (err) {
              // A later package file in this branch may share the lock file.
              await writeLocalFile(lockFileName, oldLockFileContent);
              throw err;
            }
          },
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
