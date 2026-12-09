import type { Category } from '../../../constants/index.ts';
import { GithubTagsDatasource } from '../../datasource/github-tags/index.ts';
import { NpmDatasource } from '../../datasource/npm/index.ts';
import type { LockFileMaintenanceSupport } from '../types.ts';

export { getRangeStrategy } from '../npm/index.ts';
export { updateArtifacts } from './artifacts.ts';
export { knownDepTypes, supportsDynamicDepTypesNote } from './dep-types.ts';
export { extractAllPackageFiles } from './extract.ts';
export { updateDependency } from './update.ts';

export const url = 'https://bun.sh/docs/cli/install';
export const categories: Category[] = ['js'];

export const supersedesManagers = ['npm'];
export const lockFileMaintenanceSupport: LockFileMaintenanceSupport = {
  fileNames: ['bun.lockb', 'bun.lock'],
  delegatedToPackageManager: true,
  extractListsLockFiles: true,
};
export const supportsNpmrc = true;

export const defaultConfig = {
  managerFilePatterns: ['/(^|/)bun\\.lockb?$/', '/(^|/)package\\.json$/'],
  packageRules: [
    {
      // Replacing a catalog entry would break the workspace packages referencing it
      matchDepTypes: ['/^bun\\.catalog\\./'],
      matchUpdateTypes: ['replacement'],
      enabled: false,
    },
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

export const supportedDatasources = [GithubTagsDatasource.id, NpmDatasource.id];
