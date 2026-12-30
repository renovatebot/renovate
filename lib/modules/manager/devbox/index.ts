import { DevboxDatasource } from '../../datasource/devbox/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile } from './extract.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['devbox.lock'],
  delegatedToPackageManager: true,
};

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)devbox\\.json$/'],
};

export const supportedDatasources = [DevboxDatasource.id];
