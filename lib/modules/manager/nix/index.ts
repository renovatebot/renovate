import { GitRefsDatasource } from '../../datasource/git-refs/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile } from './extract.ts';
export { getRangeStrategy } from './range.ts';
export { updateDependency } from './update.ts';

export const supportedDatasources = [GitRefsDatasource.id];
export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['flake.lock'],
  delegatedToPackageManager: true,
};

export const url = 'https://nix.dev';

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)flake\\.nix$/'],
  commitMessageTopic: '{{depName}}',
  commitMessageExtra: 'to {{newValue}}',
  enabled: false,
};
