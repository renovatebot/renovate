import { GlobalConfig } from '../../../config/global.ts';
import {
  CONFIG_VALIDATION,
  PLATFORM_RATE_LIMIT_EXCEEDED,
  REPOSITORY_CHANGED,
  TEMPORARY_ERROR,
} from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import { exec } from '../../../util/exec/index.ts';
import type { ExecOptions } from '../../../util/exec/types.ts';
import {
  deleteLocalFile,
  localPathIsFile,
  localPathIsSymbolicLink,
  readLocalFile,
  writeLocalFile,
} from '../../../util/fs/index.ts';
import { getRepoStatus } from '../../../util/git/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import { getDirectDependencyChanges } from './direct-dependencies.ts';

const generateCommand = 'bazel mod deps --lockfile_mode=update';
const probeCommand =
  'bazel mod deps "<root>" --output=json --verbose --depth=1 --check_direct_dependencies=warning --lockfile_mode=off';
const directDependencyError = regEx(
  /^ERROR: Direct dependency check failed\.\r?$/m,
);

interface RepairContext extends Pick<
  UpdateArtifact,
  'newPackageFileContent' | 'updatedDeps'
> {
  existingLockContent: string;
  applyAdditionalUpdates: NonNullable<UpdateArtifact['applyAdditionalUpdates']>;
}

function isRepositoryError(err: Error): boolean {
  return (
    err instanceof ExternalHostError ||
    [
      TEMPORARY_ERROR,
      REPOSITORY_CHANGED,
      PLATFORM_RATE_LIMIT_EXCEEDED,
      CONFIG_VALIDATION,
    ].includes(err.message)
  );
}

async function isRegularFile(path: string): Promise<boolean> {
  const [isFile, isSymlink] = await Promise.all([
    localPathIsFile(path),
    localPathIsSymbolicLink(path),
  ]);
  return isFile && !isSymlink;
}

async function checkRepairPath(path: string): Promise<void> {
  if (await localPathIsSymbolicLink(path)) {
    throw new Error(`Bazel replaced ${path} with a symbolic link`);
  }
}

async function writeRepairFile(path: string, contents: string): Promise<void> {
  await checkRepairPath(path);
  await writeLocalFile(path, contents);
}

async function repairDirectDependencies(
  lockFileName: string,
  packageFileName: string,
  options: ExecOptions,
  originalError: ExecError,
  {
    newPackageFileContent,
    existingLockContent,
    updatedDeps,
    applyAdditionalUpdates,
  }: RepairContext,
): Promise<UpdateArtifactsResult[]> {
  let retried = false;
  try {
    await checkRepairPath(packageFileName);
    await checkRepairPath(lockFileName);
    const { stdout } = await exec(probeCommand, options);
    await checkRepairPath(packageFileName);
    await checkRepairPath(lockFileName);
    const changes = getDirectDependencyChanges(
      stdout,
      newPackageFileContent,
      updatedDeps,
    );
    if (!changes) {
      throw originalError;
    }
    const repairedContent = await applyAdditionalUpdates(
      newPackageFileContent,
      changes,
    );
    if (repairedContent === null) {
      throw originalError;
    }

    await writeRepairFile(packageFileName, repairedContent);
    await writeRepairFile(lockFileName, existingLockContent);
    retried = true;
    await exec(generateCommand, options);

    await checkRepairPath(packageFileName);
    await checkRepairPath(lockFileName);
    if ((await readLocalFile(packageFileName, 'utf8')) !== repairedContent) {
      throw new Error('MODULE.bazel changed during Bazel lockfile generation');
    }
    const lockContent = await readLocalFile(lockFileName, 'utf8');
    if (!lockContent) {
      throw new Error('Could not read the regenerated MODULE.bazel.lock');
    }

    const lines = changes
      .map(
        ({ depName, currentValue, newValue }) =>
          `- \`${depName}\` from \`${currentValue}\` to \`${newValue}\``,
      )
      .sort();
    const results: UpdateArtifactsResult[] = [
      {
        file: {
          type: 'addition',
          path: packageFileName,
          contents: repairedContent,
        },
        notice: {
          file: packageFileName,
          message: `Bazel selected these direct dependency versions to satisfy the dependency graph:\n\n${lines.join('\n')}`,
        },
      },
    ];
    if (lockContent !== existingLockContent) {
      results.push({
        file: {
          type: 'addition',
          path: lockFileName,
          contents: lockContent,
        },
      });
    }
    return results;
  } catch (err) {
    // Applying the changes can write some declarations before failing.
    const restored = await Promise.allSettled([
      writeRepairFile(lockFileName, existingLockContent),
      writeRepairFile(packageFileName, newPackageFileContent),
    ]);
    const failure = restored.find((write) => write.status === 'rejected');
    if (failure) {
      throw new Error(TEMPORARY_ERROR, { cause: failure.reason });
    }
    if (retried || isRepositoryError(err)) {
      throw err;
    }
    throw originalError;
  }
}

export async function updateBazelLockfile(
  lockFileName: string,
  cwdFile: string,
  isLockFileMaintenance: boolean | undefined,
  bazeliskConstraint: string | undefined,
  repair?: RepairContext,
): Promise<UpdateArtifactsResult[] | null> {
  try {
    const allowlist = GlobalConfig.get('allowedUnsafeExecutions');

    if (!allowlist.includes('bazelModDeps')) {
      logger.once.warn(
        { command: generateCommand },
        'Bazel command was requested to run, but `bazelModDeps` is not permitted in the allowedUnsafeExecutions',
      );
      return null;
    }

    if (isLockFileMaintenance) {
      await deleteLocalFile(lockFileName);
    }

    let repairContext: RepairContext | undefined;
    if (repair && !isLockFileMaintenance) {
      const regularFiles = await Promise.all([
        isRegularFile(cwdFile),
        isRegularFile(lockFileName),
      ]);
      if (regularFiles.every((regular) => regular)) {
        repairContext = repair;
      }
    }

    const execOptions: ExecOptions = {
      cwdFile,
      docker: {},
      toolConstraints: [
        { toolName: 'bazelisk', constraint: bazeliskConstraint },
      ],
    };
    try {
      await exec(generateCommand, execOptions);
    } catch (err) {
      if (
        repairContext &&
        err instanceof ExecError &&
        directDependencyError.test(err.stderr)
      ) {
        return await repairDirectDependencies(
          lockFileName,
          cwdFile,
          execOptions,
          err,
          repairContext,
        );
      }
      throw err;
    }

    const status = await getRepoStatus();
    const lockChanged =
      status.modified.includes(lockFileName) ||
      status.not_added?.includes(lockFileName);
    if (!lockChanged && !repairContext) {
      return null;
    }

    if (repairContext) {
      await checkRepairPath(lockFileName);
    }
    const newLockContent = await readLocalFile(lockFileName, 'utf8');
    if (repairContext && !newLockContent) {
      throw new Error('Could not read the regenerated MODULE.bazel.lock');
    }
    if (!lockChanged) {
      return [];
    }
    return [
      {
        file: {
          type: 'addition',
          path: lockFileName,
          contents: newLockContent,
        },
      },
    ];
  } catch (err) {
    if (isRepositoryError(err)) {
      throw err;
    }
    logger.warn(
      { lockFile: lockFileName, err },
      'Failed to update MODULE.bazel.lock',
    );
    return [
      {
        artifactError: {
          fileName: lockFileName,
          stderr: err.message,
        },
      },
    ];
  }
}
