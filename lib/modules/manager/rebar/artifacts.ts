import { isEmptyArray, isString } from '@sindresorhus/is';
import { quote } from 'shlex';
import upath from 'upath';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import {
  findLocalSiblingOrParent,
  readLocalFile,
} from '../../../util/fs/index.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import {
  artifactErrorResult,
  resolveToolConstraint,
  updateLockFile,
} from '../util.ts';

export async function updateArtifacts({
  packageFileName,
  updatedDeps,
  newPackageFileContent,
  config,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  logger.debug(`rebar.updateArtifacts(${packageFileName})`);
  const { isLockFileMaintenance } = config;

  // rebar.lock only holds the deps of the default profile
  const lockedDeps = updatedDeps
    .filter((dep) => dep.depType === 'default')
    .map((dep) => dep.depName)
    .filter(isString);

  if (isEmptyArray(lockedDeps) && !isLockFileMaintenance) {
    logger.debug('No updated rebar deps in rebar.lock');
    return null;
  }

  const lockFileName = await findLocalSiblingOrParent(
    packageFileName,
    'rebar.lock',
  );
  if (!lockFileName) {
    logger.debug('No rebar.lock found');
    return null;
  }

  if (
    isLockFileMaintenance &&
    upath.dirname(lockFileName) !== upath.dirname(packageFileName)
  ) {
    logger.debug(
      `Skipping lock file maintenance for ${packageFileName}, ${lockFileName} belongs to the umbrella root`,
    );
    return null;
  }

  const existingLockFileContent = await readLocalFile(lockFileName, 'utf8');
  if (!existingLockFileContent) {
    logger.debug(`No ${lockFileName} found`);
    return null;
  }

  const execOptions: ExecOptions = {
    cwdFile: lockFileName,
    docker: {},
    toolConstraints: [
      {
        toolName: 'erlang',
        constraint: await resolveToolConstraint(config, 'erlang'),
      },
    ],
  };

  const command = isLockFileMaintenance
    ? 'rebar3 upgrade --all'
    : `rebar3 upgrade ${quote(lockedDeps.join(','))}`;

  try {
    return await updateLockFile({
      lockFileName,
      existingLockFileContent,
      packageFile: { path: packageFileName, contents: newPackageFileContent },
      run: () => exec(command, execOptions),
    });
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.debug(
      { err, message: err.message, command },
      'Failed to update rebar.lock',
    );
    return artifactErrorResult(lockFileName, err);
  }
}
