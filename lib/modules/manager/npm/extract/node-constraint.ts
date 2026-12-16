import upath from 'upath';
import type { PackageFile } from '../../types.ts';
import { deriveNodeConstraint } from '../post-update/node-version.ts';
import { lazyLoadPackageJson } from '../post-update/utils.ts';
import type { NpmManagerData } from '../types.ts';

/**
 * Keeps the Node constraint which the post-update derives for the npm or pnpm lock file in the `managerData` of its package files, as the status checks run before the base branch is checked out and cannot read the `.nvmrc` or `.node-version`.
 */
export async function setNodeConstraint(
  packageFiles: Partial<PackageFile<NpmManagerData>>[],
): Promise<void> {
  const constraints = new Map<string, string | null>();
  for (const { managerData } of packageFiles) {
    const lockFile = managerData?.npmLock ?? managerData?.pnpmLockFile;
    if (!managerData || !lockFile) {
      continue;
    }
    const lockFileDir = upath.dirname(lockFile);
    if (!constraints.has(lockFileDir)) {
      constraints.set(
        lockFileDir,
        await deriveNodeConstraint(
          lockFileDir,
          lazyLoadPackageJson(lockFileDir),
        ),
      );
    }
    const constraint = constraints.get(lockFileDir);
    if (constraint) {
      managerData.nodeConstraint = constraint;
    }
  }
}
