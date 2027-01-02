import type { Category } from '../../../constants/index.ts';
import { BitbucketTagsDatasource } from '../../datasource/bitbucket-tags/index.ts';
import { DockerDatasource } from '../../datasource/docker/index.ts';
import { GitTagsDatasource } from '../../datasource/git-tags/index.ts';
import { GithubReleasesDatasource } from '../../datasource/github-releases/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { HelmDatasource } from '../../datasource/helm/index.ts';
import { TerraformModuleDatasource } from '../../datasource/terraform-module/index.ts';
import { TerraformProviderDatasource } from '../../datasource/terraform-provider/index.ts';
import type {
  LockFileMaintenanceSupport,
  MinimumReleaseAgeSupport,
} from '../types.ts';

export { extractPackageFile } from './extract.ts';
export {
  enforcesMinimumReleaseAge,
  updateArtifacts,
} from './lockfile/index.ts';
export { updateLockedDependency } from './lockfile/update-locked.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['.terraform.lock.hcl'],
  delegatedToPackageManager: false,
};

export const minimumReleaseAgeSupport: MinimumReleaseAgeSupport = {
  terraform: {
    enforcedInLockFile: true,
    note: 'Renovate selects the provider versions itself during lock file maintenance and applies `minimumReleaseAge`.',
  },
};

export const url = 'https://developer.hashicorp.com/terraform/docs';
export const categories: Category[] = ['iac', 'terraform'];

export const defaultConfig = {
  commitMessageTopic: 'Terraform {{depName}}',
  managerFilePatterns: [
    '**/*.tf',
    '**/*.tf.json',
    '**/*.tofu',
    '**/*.tofu.json',
  ],
  pinDigests: false,
};

export const supportedDatasources = [
  BitbucketTagsDatasource.id,
  DockerDatasource.id,
  GitTagsDatasource.id,
  GithubTagsDatasource.id,
  GithubReleasesDatasource.id,
  HelmDatasource.id,
  TerraformModuleDatasource.id,
  TerraformProviderDatasource.id,
];

export { knownDepTypes } from './dep-types.ts';
