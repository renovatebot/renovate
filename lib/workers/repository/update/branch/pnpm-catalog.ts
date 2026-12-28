import { findPackages } from 'find-packages';
import upath from 'upath';
import { GlobalConfig } from '../../../../config/global.ts';
import { pnpmWorkspaceOverrides } from '../../../../modules/manager/npm/dep-types.ts';
import {
  PNPM_CATALOG_DEPENDENCY,
  getReferencedCatalog,
} from '../../../../modules/manager/npm/extract/common/catalogs.ts';
import { extractPnpmFilters } from '../../../../modules/manager/npm/extract/pnpm.ts';
import type { NpmManagerData } from '../../../../modules/manager/npm/types.ts';
import type { PackageFile } from '../../../../modules/manager/types.ts';
import { coerceArray } from '../../../../util/array.ts';
import { getParentDir } from '../../../../util/fs/index.ts';
import { regEx } from '../../../../util/regex.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../../types.ts';
import { replacementAlreadyExists } from '../../common.ts';

/** the fields in which pnpm resolves `catalog:` */
const referenceDepTypes = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'resolutions',
  'pnpm.overrides',
  pnpmWorkspaceOverrides,
];

/**
 * Returns the package files of a pnpm workspace, which are the root and the packages matching `packages`.
 */
async function getWorkspaceFiles(workspaceFile: string): Promise<string[]> {
  const localDir = GlobalConfig.get('localDir');
  const filters = await extractPnpmFilters(workspaceFile);
  const packages = await findPackages(
    upath.join(localDir, getParentDir(workspaceFile)),
    {
      patterns: filters ?? ['.'],
      includeRoot: true,
      ignore: ['**/node_modules/**', '**/bower_components/**'],
    },
  );
  const packageFiles = packages.map(({ dir }) =>
    upath.join(upath.relative(localDir, dir), 'package.json'),
  );
  return [workspaceFile, ...packageFiles];
}

/**
 * Renames the package which a key selects, e.g. `foo` in the override `parent>foo@1`.
 */
function renameKey(key: string, name: string, newName: string): string {
  return key.replace(
    regEx(`^(?<parent>.*[>/])?${RegExp.escape(name)}(?<range>@.*)?$`),
    `$<parent>${newName}$<range>`,
  );
}

/**
 * Returns the upgrades of the branch, together with an upgrade for each `catalog:` reference to a pnpm catalog entry which the branch renames.
 */
export async function withCatalogReferences(
  config: BranchConfig,
): Promise<BranchUpgradeConfig[]> {
  const renames = config.upgrades.filter(
    ({ depType, depName, newName }) =>
      depType?.startsWith(`${PNPM_CATALOG_DEPENDENCY}.`) &&
      newName &&
      newName !== depName,
  );
  if (!renames.length) {
    return config.upgrades;
  }
  const workspaceFiles: Record<string, string[]> = {};
  for (const { packageFile } of renames) {
    workspaceFiles[packageFile!] = await getWorkspaceFiles(packageFile!);
  }

  const upgrades = [...config.upgrades];
  const packageFiles = coerceArray(
    config.packageFiles?.npm,
  ) as PackageFile<NpmManagerData>[];
  for (const { packageFile, deps } of packageFiles) {
    for (const dep of deps) {
      const { depType, depName, managerData, currentValue } = dep;
      const name = dep.packageName ?? depName!;
      const catalogDepType = `${PNPM_CATALOG_DEPENDENCY}.${getReferencedCatalog(currentValue)}`;
      const newName = renames.find(
        (rename) =>
          rename.depType === catalogDepType &&
          rename.depName === name &&
          workspaceFiles[rename.packageFile!].includes(packageFile),
      )?.newName;
      if (
        newName &&
        referenceDepTypes.includes(depType!) &&
        !replacementAlreadyExists(deps, dep, newName)
      ) {
        upgrades.push({
          manager: 'npm',
          branchName: config.branchName,
          packageFile,
          depType,
          depName,
          managerData,
          newName: renameKey(managerData?.key ?? depName!, name, newName),
          newValue: currentValue!,
        });
      }
    }
  }

  // The update of a dependency also changes its entry in `resolutions`, so the updates which look up that entry by its old name have to come first.
  return [
    ...upgrades.filter(({ depType }) => depType === 'resolutions'),
    ...upgrades.filter(({ depType }) => depType !== 'resolutions'),
  ];
}
