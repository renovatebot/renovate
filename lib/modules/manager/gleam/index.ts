import type { Category } from '../../../constants/index.ts';
import { HexDatasource } from '../../datasource/hex/index.ts';

export const categories: Category[] = ['elixir'];

import * as hexVersioning from '../../versioning/hex/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';
export { getRangeStrategy } from './range.ts';

export const url = 'https://gleam.run/documentation';

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)gleam.toml$/'],
  versioning: hexVersioning.id,
};

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['manifest.toml'],
  delegatedToPackageManager: true,
};
export const supportedDatasources = [HexDatasource.id];
