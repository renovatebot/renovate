import type { VulnerabilityAlertSource } from '../../../config/types.ts';
import type { Category } from '../../../constants/index.ts';
import { GithubReleasesDatasource } from '../../datasource/github-releases/index.ts';
import { PypiDatasource } from '../../datasource/pypi/index.ts';
import type {
  LockFileMaintenanceSupport,
  MinimumReleaseAgeSupport,
} from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile } from './extract.ts';
export { getRangeStrategy } from './range.ts';
export { bumpPackageVersion } from './update.ts';
export { updateLockedDependency } from './update-locked.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['pdm.lock', 'uv.lock'],
  delegatedToPackageManager:
    'Delegated to the underlying package manager CLI - `pdm` or `uv` - depending on which lockfile format the project uses.',
  extractListsLockFiles: true,
};

export const displayName = 'PEP 621';
export const url = 'https://peps.python.org/pep-0621';
export const categories: Category[] = ['python'];

export const minimumReleaseAgeSupport: MinimumReleaseAgeSupport = {
  uv: {},
  pdm: {},
};

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)pyproject\\.toml$/'],
};

export const supportedDatasources = [
  GithubReleasesDatasource.id,
  PypiDatasource.id,
];

// `uv` projects only: a `uv.lock` transitive dependency is extracted, and any
// alert which matches it clears its `lockfile-only` skip, whichever source the
// alert came from - they are all `packageRules` by the time it is looked up
export const supportsTransitiveRemediation: Partial<
  Record<VulnerabilityAlertSource, true>
> = {
  $platform: true,
  OSV: true,
  packageRules: true,
};

export { knownDepTypes, supportsDynamicDepTypesNote } from './dep-types.ts';
