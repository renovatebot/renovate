import type { DepTypeMetadata } from '../types.ts';

export const pnpmWorkspaceOverrides = 'pnpm-workspace.overrides' as const;

export const packageLockTransitive = 'package-lock.json' as const;

export const knownDepTypes = [
  {
    depType: 'dependencies',
    prettyDepType: 'dependency',
    description: 'Listed under `dependencies`',
  },
  {
    depType: 'devDependencies',
    prettyDepType: 'devDependency',
    description: 'Listed under `devDependencies`',
  },
  {
    depType: 'optionalDependencies',
    prettyDepType: 'optionalDependency',
    description: 'Listed under `optionalDependencies`',
  },
  {
    depType: 'peerDependencies',
    prettyDepType: 'peerDependency',
    description: 'Listed under `peerDependencies`',
  },
  {
    depType: 'engines',
    prettyDepType: 'engine',
    description: 'Listed under `engines`',
  },
  {
    depType: 'volta',
    prettyDepType: 'volta',
    description: 'Listed under `volta`',
  },
  {
    depType: 'resolutions',
    prettyDepType: 'resolutions',
    description: 'Listed under `resolutions` (Yarn)',
  },
  {
    depType: 'packageManager',
    prettyDepType: 'packageManager',
    description: 'Listed under `packageManager`',
  },
  {
    depType: 'overrides',
    prettyDepType: 'overrides',
    description: 'Listed under `overrides`',
  },
  {
    depType: 'pnpm',
    prettyDepType: 'pnpm',
    description: 'Listed under the top-level `pnpm` field',
  },
  {
    depType: 'pnpm.overrides',
    prettyDepType: 'overrides',
    description: 'Listed under `pnpm.overrides`',
  },
  {
    depType: 'devEngines.runtime',
    prettyDepType: 'devEngines.runtime',
    description: 'Listed under `devEngines.runtime`',
  },
  {
    depType: 'devEngines.packageManager',
    prettyDepType: 'devEngines.packageManager',
    description: 'Listed under `devEngines.packageManager`',
  },
  {
    depType: pnpmWorkspaceOverrides,
    prettyDepType: 'overrides',
    description: 'Listed under `overrides` in a pnpm workspace YAML file',
  },
  {
    depType: packageLockTransitive,
    prettyDepType: 'transitive',
    description:
      'Transitive dependency resolved in `package-lock.json` or `npm-shrinkwrap.json`. Only extracted when vulnerability alerts are enabled, and only updated to remediate a vulnerability.',
  },
] as const satisfies readonly DepTypeMetadata[];

/**
 * Checks whether the dep type is `packageManager` or `devEngines.packageManager`.
 */
export function isPackageManagerDepType(depType: string | undefined): boolean {
  return (
    depType === 'packageManager' || depType === 'devEngines.packageManager'
  );
}

/**
 * Checks whether the dep type is `devEngines.runtime` or `devEngines.packageManager`.
 */
export function isDevEnginesDepType(depType: string | undefined): boolean {
  return (
    depType === 'devEngines.runtime' || depType === 'devEngines.packageManager'
  );
}

/**
 * Checks whether the dep type is `engines`, `packageManager`, `devEngines.runtime` or `devEngines.packageManager`.
 */
export function isToolDepType(depType: string | undefined): boolean {
  return (
    depType === 'engines' ||
    isPackageManagerDepType(depType) ||
    isDevEnginesDepType(depType)
  );
}

export const supportsDynamicDepTypesNote =
  'Additionally, catalog dependencies produce dynamic `depType` values: `pnpm.catalog.<name>` for [pnpm catalogs](https://pnpm.io/catalogs#defining-catalogs) and `yarn.catalog.<name>` for [yarn catalogs](https://yarnpkg.com/features/catalogs).';
