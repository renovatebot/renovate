import { GitRefsDatasource } from '../../datasource/git-refs/index.ts';
import { GitTagsDatasource } from '../../datasource/git-tags/index.ts';
import { GithubDigestDatasource } from '../../datasource/github-digest/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { GitlabTagsDatasource } from '../../datasource/gitlab-tags/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';

export const displayName = 'APM';
export const url = 'https://github.com/microsoft/apm';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['apm.lock.yaml'],
  // `apm install` regenerates `apm.lock.yaml` (and the deployed harness files).
  delegatedToPackageManager: true,
};

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)apm\\.ya?ml$/'],
};

export const supportedDatasources = [
  GithubTagsDatasource.id,
  GitlabTagsDatasource.id,
  GitTagsDatasource.id,
  GithubDigestDatasource.id,
  GitRefsDatasource.id,
];
