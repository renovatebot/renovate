import type { Category } from '../../../constants/index.ts';
import { GitRefsDatasource } from '../../datasource/git-refs/index.ts';
import { GitTagsDatasource } from '../../datasource/git-tags/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { GitlabTagsDatasource } from '../../datasource/gitlab-tags/index.ts';
import { HexDatasource } from '../../datasource/hex/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { getRangeStrategy } from '../mix/range.ts';
export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes, supportsDynamicDepTypesNote } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';

export const url = 'https://rebar3.org';
export const categories: Category[] = ['erlang'];

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)rebar\\.config$/'],
};

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['rebar.lock'],
  delegatedToPackageManager: true,
  extractListsLockFiles: true,
};
export const supportedDatasources = [
  GithubTagsDatasource.id,
  GitlabTagsDatasource.id,
  GitRefsDatasource.id,
  GitTagsDatasource.id,
  HexDatasource.id,
];
