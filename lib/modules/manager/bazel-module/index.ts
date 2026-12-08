import type { Category } from '../../../constants/index.ts';
import { BazelDatasource } from '../../datasource/bazel/index.ts';
import { CrateDatasource } from '../../datasource/crate/index.ts';
import { DockerDatasource } from '../../datasource/docker/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { MavenDatasource } from '../../datasource/maven/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes } from './dep-types.ts';
export { extractPackageFile } from './extract.ts';

export const url = 'https://bazel.build/external/module';
export const categories: Category[] = ['bazel'];

export const defaultConfig = {
  managerFilePatterns: ['/(^|/|\\.)MODULE\\.bazel$/'],
};

export const supportedDatasources = [
  BazelDatasource.id,
  CrateDatasource.id,
  DockerDatasource.id,
  GithubTagsDatasource.id,
  MavenDatasource.id,
];

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['MODULE.bazel.lock'],
  delegatedToPackageManager: true,
};
