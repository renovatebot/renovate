import type { VulnerabilityAlertSource } from '../../../config/types.ts';
import type { Category } from '../../../constants/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { NodeVersionDatasource } from '../../datasource/node-version/index.ts';
import { NpmDatasource } from '../../datasource/npm/index.ts';
import type {
  LockFileMaintenanceSupport,
  MinimumReleaseAgeSupport,
} from '../types.ts';
import {
  minReleaseAgeNpmRange,
  minimumReleaseAgeEnforcedPnpmRange,
  minimumReleaseAgePnpmRange,
  minimumReleaseAgeYarnRange,
} from './minimum-release-age.ts';

export { updateArtifacts } from './artifacts.ts';
export { detectGlobalConfig } from './detect.ts';
export { extractAllPackageFiles } from './extract/index.ts';
export { enforcesMinimumReleaseAge } from './minimum-release-age.ts';
export { getRangeStrategy } from './range.ts';
export {
  bumpPackageVersion,
  updateDependency,
  updateLockedDependency,
} from './update/index.ts';

export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
  delegatedToPackageManager:
    'Delegated to the underlying package manager CLI - `npm`, `pnpm`, or Yarn - depending on which lock file is present.',
};
export const supportsNpmrc = true;

export const displayName = 'npm';
export const url = 'https://docs.npmjs.com';
export const categories: Category[] = ['js'];

export const minimumReleaseAgeSupport: MinimumReleaseAgeSupport = {
  npm: {
    passesMinimumReleaseAge: true,
    readsConfiguredAge: minReleaseAgeNpmRange,
    enforcedInLockFile: true,
    note: 'Passes `--before`, unless `.npmrc` sets `min-release-age`. If `minimumReleaseAgePackageManagerSync` is enabled, reads `.npmrc`, see [npm](#npm).',
  },
  pnpm: {
    passesMinimumReleaseAge: minimumReleaseAgePnpmRange,
    readsConfiguredAge: minimumReleaseAgePnpmRange,
    enforcedInLockFile: minimumReleaseAgeEnforcedPnpmRange,
    note: 'If `minimumReleaseAgePackageManagerSync` is enabled, passes `--config.minimum-release-age` and reads `pnpm-workspace.yaml`, see [pnpm](#pnpm).',
  },
  yarn: {
    passesMinimumReleaseAge: minimumReleaseAgeYarnRange,
    readsConfiguredAge: minimumReleaseAgeYarnRange,
    enforcedInLockFile: minimumReleaseAgeYarnRange,
    note: 'If `minimumReleaseAgePackageManagerSync` is enabled, passes `YARN_NPM_MINIMAL_AGE_GATE` and reads `.yarnrc.yml`, see [Yarn](#yarn).',
  },
};

export const defaultConfig = {
  managerFilePatterns: [
    '/(^|/)package\\.json$/',
    '/(^|/)pnpm-workspace\\.yaml$/',
    '/(^|/)\\.yarnrc\\.yml$/',
  ],
  digest: {
    prBodyDefinitions: {
      Change:
        '{{#if displayFrom}}`{{{displayFrom}}}` → {{else}}{{#if currentValue}}`{{{currentValue}}}` → {{/if}}{{/if}}{{#if displayTo}}`{{{displayTo}}}`{{else}}`{{{newValue}}}`{{/if}}',
    },
  },
  prBodyDefinitions: {
    Change:
      "[{{#if displayFrom}}`{{{displayFrom}}}` → {{else}}{{#if currentValue}}`{{{currentValue}}}` → {{/if}}{{/if}}{{#if displayTo}}`{{{displayTo}}}`{{else}}`{{{newValue}}}`{{/if}}]({{#if packageName}}https://renovatebot.com/diffs/npm/{{replace '/' '%2f' packageName}}/{{{currentVersion}}}/{{{newVersion}}}{{/if}})",
  },
};

// `package-lock.json` only: a transitive dependency is extracted, and any alert
// which matches it clears its `lockfile-only` skip, whichever source the alert
// came from - they are all `packageRules` by the time it is looked up
export const supportsTransitiveRemediation: Partial<
  Record<VulnerabilityAlertSource, true>
> = {
  $platform: true,
  OSV: true,
  packageRules: true,
};

export const supportedDatasources = [
  GithubTagsDatasource.id,
  NpmDatasource.id,
  NodeVersionDatasource.id,
];

export { knownDepTypes, supportsDynamicDepTypesNote } from './dep-types.ts';
