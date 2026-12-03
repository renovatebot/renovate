import type { Category } from '../../../constants/index.ts';
import { DockerDatasource } from '../../datasource/docker/index.ts';

export const categories: Category[] = ['helm', 'kubernetes'];

import { HelmDatasource } from '../../datasource/helm/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { extractPackageFile } from './extract.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['vendir.lock.yml'],
  delegatedToPackageManager: true,
};

export const displayName = 'vendir';
export const url = 'https://carvel.dev/vendir/docs/latest';

export const defaultConfig = {
  commitMessageTopic: 'vendir {{depName}}',
  managerFilePatterns: ['/(^|/)vendir\\.yml$/'],
};

export const supportedDatasources = [HelmDatasource.id, DockerDatasource.id];

export { knownDepTypes } from './dep-types.ts';
