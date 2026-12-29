export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';

import type { Category } from '../../../constants/index.ts';

export { getRangeStrategy } from './range.ts';

import { ConanDatasource } from '../../datasource/conan/index.ts';
import * as conan from '../../versioning/conan/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['conan.lock'],
  delegatedToPackageManager: true,
};
export const url = 'https://docs.conan.io';
export const categories: Category[] = ['c'];

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)conanfile\\.(txt|py)$/'],
  datasource: ConanDatasource.id,
  versioning: conan.id,
};

export const supportedDatasources = [ConanDatasource.id];
