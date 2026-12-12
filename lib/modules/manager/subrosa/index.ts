import type { Category } from '../../../constants/index.ts';
import { CrateDatasource } from '../../datasource/crate/index.ts';
import * as cargoVersioning from '../../versioning/cargo/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { getRangeStrategy } from '../cargo/range.ts';
export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile, updateDependency } from './extract.ts';
export { updateLockedDependency } from './locks.ts';

export const url = 'https://subrosa.sh';
export const categories: Category[] = ['rust'];
export const supportedDatasources = [CrateDatasource.id];
export const defaultConfig = {
  managerFilePatterns: ['/(^|/)subrosa\\.toml$/'],
  versioning: cargoVersioning.id,
};
export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['subrosa.lock'],
  delegatedToPackageManager: true,
};
