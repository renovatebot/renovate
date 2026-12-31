import type { Category } from '../../../constants/index.ts';
import { JuliaDatasource } from '../../datasource/julia/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';
export { getRangeStrategy } from './range.ts';
export { bumpPackageVersion } from './update.ts';

export const displayName = 'Julia';
export const url = 'https://pkgdocs.julialang.org/v1/compatibility/';
export const categories: Category[] = ['julia'];

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)(Julia)?Project\\.toml$/'],
};

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: [
    'Manifest.toml',
    'JuliaManifest.toml',
    'Manifest-vX.Y.toml',
    'JuliaManifest-vX.Y.toml',
  ],
  delegatedToPackageManager: true,
  extractListsLockFiles: true,
};

export const supportedDatasources = [JuliaDatasource.id];
