import { pnpmWorkspaceOverrides } from '../../modules/manager/npm/dep-types.ts';
import {
  PNPM_CATALOG_DEPENDENCY,
  getReferencedCatalog,
} from '../../modules/manager/npm/extract/common/catalogs.ts';
import type { NpmManagerData } from '../../modules/manager/npm/types.ts';
import type {
  PackageDependency,
  PackageFile,
} from '../../modules/manager/types.ts';
import { coerceArray } from '../../util/array.ts';
import { regEx } from '../../util/regex.ts';
import type { CatalogReferenceUpgrade } from '../types.ts';
import { replacementAlreadyExists } from './common.ts';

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

interface CatalogReference {
  file: PackageFile<NpmManagerData>;
  dep: PackageDependency<NpmManagerData>;
}

/**
 * Returns the `catalog:` references which have to be renamed if `entry` gets `newName`, which are none if it is not an entry of a pnpm catalog.
 */
function getCatalogReferences(
  entry: PackageDependency,
  newName: string,
  entryFile: PackageFile,
  packageFiles: Record<string, PackageFile[]>,
): CatalogReference[] {
  if (
    newName === entry.depName ||
    !entry.depType?.startsWith(`${PNPM_CATALOG_DEPENDENCY}.`)
  ) {
    return [];
  }
  const workspaceFile = entryFile.packageFile;
  const files = coerceArray(packageFiles.npm) as PackageFile<NpmManagerData>[];
  return files
    .filter(
      ({ packageFile, managerData }) =>
        packageFile === workspaceFile ||
        managerData?.pnpmWorkspaceFile === workspaceFile,
    )
    .flatMap((file) => file.deps.map((dep) => ({ file, dep })))
    .filter(
      ({ dep }) =>
        referenceDepTypes.includes(dep.depType!) &&
        (dep.packageName ?? dep.depName) === entry.depName &&
        `${PNPM_CATALOG_DEPENDENCY}.${getReferencedCatalog(dep.currentValue)}` ===
          entry.depType,
    );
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
 * Returns the upgrades which rename the `catalog:` references to `entry` if it gets `newName`.
 */
export function getCatalogReferenceUpgrades(
  entry: PackageDependency,
  newName: string,
  entryFile: PackageFile,
  packageFiles: Record<string, PackageFile[]>,
): CatalogReferenceUpgrade[] {
  return getCatalogReferences(entry, newName, entryFile, packageFiles).map(
    ({ file, dep: { depType, depName, managerData, currentValue } }) => ({
      packageFile: file.packageFile,
      depType,
      depName,
      managerData,
      newName: renameKey(managerData?.key ?? depName!, entry.depName!, newName),
      newValue: currentValue!,
    }),
  );
}

/**
 * Returns the package file in which a replacement of `dep` has to rename a dependency to `newName`, but which already has a dependency with that name.
 */
export function findFileWithReplacement(
  dep: PackageDependency,
  newName: string,
  packageFile: PackageFile,
  packageFiles: Record<string, PackageFile[]>,
): string | undefined {
  return [
    { file: packageFile, dep },
    ...getCatalogReferences(dep, newName, packageFile, packageFiles),
  ].find((renamed) =>
    replacementAlreadyExists(renamed.file.deps, renamed.dep, newName),
  )?.file.packageFile;
}
