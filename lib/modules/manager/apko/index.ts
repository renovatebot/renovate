import type { Category } from '../../../constants/index.ts';
import { ApkDatasource } from '../../datasource/apk/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile } from './extract.ts';

export const url =
  'https://github.com/chainguard-dev/apko/blob/main/docs/apko_file.md';
export const categories: Category[] = ['docker'];

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['apko.lock.json'],
  delegatedToPackageManager: true,
  extractListsLockFiles: true,
};

export const supportedDatasources = [ApkDatasource.id];

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)apko\\.ya?ml$/'],
};
