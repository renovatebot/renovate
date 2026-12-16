import {
  isBazelModDepsAllowed,
  updateBazelLockfile,
} from '../../../../modules/manager/bazel-module/lockfile.ts';
import type { UpdateArtifactsResult } from '../../../../modules/manager/types.ts';
import { resolveToolConstraint } from '../../../../modules/manager/util.ts';
import { coerceArray } from '../../../../util/array.ts';
import {
  findLocalSiblingOrParent,
  getSiblingFileName,
  localPathIsFile,
} from '../../../../util/fs/index.ts';
import type { BranchConfig } from '../../../types.ts';
import { writeUpdatedFiles } from './artifacts.ts';

export async function updateDependentBazelLockfiles(
  config: BranchConfig,
): Promise<UpdateArtifactsResult[]> {
  const results: UpdateArtifactsResult[] = [];
  if (config.skipArtifactsUpdate || config.artifactErrors?.length) {
    return results;
  }

  const files = [
    ...coerceArray(config.updatedPackageFiles),
    ...coerceArray(config.updatedArtifacts),
  ];
  const changedPaths = new Set(files.map(({ path }) => path));
  const packageFiles = new Set<string>();
  for (const upgrade of config.upgrades) {
    if (
      !upgrade.packageFile ||
      !upgrade.postUpdateOptions?.includes('bazelModDeps')
    ) {
      continue;
    }
    const inputs = [
      upgrade.packageFile,
      upgrade.lockFile,
      ...coerceArray(upgrade.lockFiles),
    ];
    if (inputs.some((path) => path && changedPaths.has(path))) {
      packageFiles.add(upgrade.packageFile);
    }
  }

  const modules = new Map<string, string>();
  for (const packageFile of packageFiles) {
    const moduleFile = await findLocalSiblingOrParent(
      packageFile,
      'MODULE.bazel',
    );
    if (!moduleFile || modules.has(moduleFile)) {
      continue;
    }
    const lockFile = getSiblingFileName(moduleFile, 'MODULE.bazel.lock');
    if (await localPathIsFile(lockFile)) {
      modules.set(moduleFile, lockFile);
    }
  }

  if (modules.size && isBazelModDepsAllowed()) {
    await writeUpdatedFiles(files);
    const bazelisk = await resolveToolConstraint(config, 'bazelisk');
    for (const [moduleFile, lockFile] of modules) {
      const updated = await updateBazelLockfile(
        lockFile,
        moduleFile,
        false,
        bazelisk,
      );
      results.push(...coerceArray(updated));
    }
  }
  return results;
}
