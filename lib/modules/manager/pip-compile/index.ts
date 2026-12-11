import type { Category } from '../../../constants/index.ts';
import { GitTagsDatasource } from '../../datasource/git-tags/index.ts';
import { PypiDatasource } from '../../datasource/pypi/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractAllPackageFiles, extractPackageFile } from './extract.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['requirements.txt', 'pylock.toml'],
  delegatedToPackageManager: true,
  extractListsLockFiles: true,
};

export const displayName = 'pip-compile';
export const url =
  'https://pip-tools.readthedocs.io/en/latest/reference/pip-compile/';
export const categories: Category[] = ['python'];

export const defaultConfig = {
  managerFilePatterns: [],
  lockFileMaintenance: {
    enabled: true,
    branchTopic: 'pip-compile-refresh',
    commitMessageAction: 'Refresh pip-compile outputs',
  },
};

export const supportedDatasources = [PypiDatasource.id, GitTagsDatasource.id];

export { knownDepTypes } from './dep-types.ts';
