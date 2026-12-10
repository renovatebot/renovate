import { quote } from 'shlex';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { exec } from '../../../util/exec/index.ts';
import {
  findLocalSiblingOrParent,
  writeLocalFile,
} from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import {
  artifactErrorResult,
  fileAddition,
  resolveToolConstraint,
} from '../util.ts';
import { lockedPackages } from './locks.ts';

export async function updateArtifacts({
  packageFileName,
  newPackageFileContent,
  updatedDeps,
  config,
}: UpdateArtifact): Promise<UpdateArtifactsResult[] | null> {
  if (!config.isLockFileMaintenance && !updatedDeps.length) {
    return null;
  }
  const root = await findLocalSiblingOrParent(packageFileName, 'subrosa.lock');
  if (!root) {
    return null;
  }
  try {
    const before = await lockedPackages(root);
    await writeLocalFile(packageFileName, newPackageFileContent);
    const names = config.isLockFileMaintenance
      ? [...before.versions.keys()]
      : [...new Set(updatedDeps.map((dep) => dep.packageName ?? dep.depName))];
    if (!names.length) {
      return null;
    }
    const args = names.map((name) => {
      if (!name || !regEx(/^[A-Za-z0-9_-]+$/).test(name)) {
        throw new Error('Invalid native package name');
      }
      return quote(name);
    });
    await exec(['sr update --', ...args].join(' '), {
      cwdFile: packageFileName,
      docker: {},
      toolConstraints: [
        {
          toolName: 'subrosa',
          constraint: await resolveToolConstraint(config, 'subrosa'),
        },
      ],
    });
    const after = await lockedPackages(root);
    for (const dep of updatedDeps) {
      const name = dep.packageName ?? dep.depName;
      if (
        name &&
        dep.newVersion &&
        !after.versions.get(name)?.has(dep.newVersion)
      ) {
        throw new Error(
          `The native resolver did not select ${name} ${dep.newVersion}`,
        );
      }
    }
    const changed = [...after.files].filter(
      ([file, content]) => before.files.get(file) !== content,
    );
    return changed.length
      ? changed.map(([file, content]) => fileAddition(file, content))
      : null;
  } catch (err) {
    if (err.message === TEMPORARY_ERROR) {
      throw err;
    }
    logger.debug({ err, root }, 'Could not update native locks');
    return artifactErrorResult(root, err);
  }
}
