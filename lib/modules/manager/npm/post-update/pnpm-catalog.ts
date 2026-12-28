import { logger } from '../../../../logger/index.ts';
import { coerceArray } from '../../../../util/array.ts';
import {
  findLocalSiblingOrParent,
  readLocalFile,
} from '../../../../util/fs/index.ts';
import { regEx } from '../../../../util/regex.ts';
import type { PostUpdateConfig } from '../../types.ts';
import { pnpmWorkspaceOverrides } from '../dep-types.ts';
import { PNPM_CATALOG_DEPENDENCY } from '../extract/common/catalogs.ts';
import type { NpmManagerData } from '../types.ts';
import { updateDependency } from '../update/dependency/index.ts';
import type {
  AdditionalPackageFiles,
  PnpmCatalogReferenceFile,
} from './types.ts';

const catalogDepTypePrefix = `${PNPM_CATALOG_DEPENDENCY}.`;

const referencingDepTypes = new Set([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'pnpm.overrides',
  'resolutions',
  pnpmWorkspaceOverrides,
]);

interface CatalogRename {
  catalogName: string;
  depName: string;
  newName: string;
  workspaceFile: string;
}

function referencesCatalog(
  value: string | null | undefined,
  catalogName: string,
): boolean {
  if (value === `catalog:${catalogName}`) {
    return true;
  }
  return catalogName === 'default' && value === 'catalog:';
}

/**
 * Renames the package which `key` selects, where an override key can have a parent and a range, e.g. `parent>foo@1`.
 * Returns `null` if `key` selects another package.
 */
function renameKey(
  key: string,
  { depName, newName }: CatalogRename,
): string | null {
  const match = regEx(
    `^(?<parent>.*[^ |@]>)?${RegExp.escape(depName)}(?<range>@.*)?$`,
  ).exec(key);
  if (!match?.groups) {
    return null;
  }
  const { parent = '', range = '' } = match.groups;
  return `${parent}${newName}${range}`;
}

function getCatalogRenames(
  config: PostUpdateConfig<NpmManagerData>,
): CatalogRename[] {
  const updatedFiles = new Set(
    config.updatedPackageFiles?.map((file) => file.path),
  );
  const renames: CatalogRename[] = [];
  for (const { depType, depName, newName, packageFile } of config.upgrades) {
    if (
      !depType?.startsWith(catalogDepTypePrefix) ||
      !depName ||
      !newName ||
      newName === depName ||
      // only follow catalog entries which were renamed in this update
      !packageFile ||
      !updatedFiles.has(packageFile)
    ) {
      continue;
    }
    renames.push({
      catalogName: depType.slice(catalogDepTypePrefix.length),
      depName,
      newName,
      workspaceFile: packageFile,
    });
  }
  return renames;
}

/**
 * Returns the contents of the files updated in this branch, where an artifact replaces the package file of the same path as in the commit.
 */
function getUpdatedContents(
  config: PostUpdateConfig<NpmManagerData>,
): Map<string, string> {
  const contents = new Map<string, string>();
  const files = [
    ...coerceArray(config.updatedPackageFiles),
    ...coerceArray(config.updatedArtifacts),
  ];
  for (const file of files) {
    if (file.type === 'addition' && file.contents) {
      contents.set(file.path, file.contents.toString());
    }
  }
  return contents;
}

async function readPackageFile(
  fileName: string,
  updatedContents: Map<string, string>,
): Promise<string | null> {
  const updatedContent = updatedContents.get(fileName);
  if (updatedContent !== undefined) {
    return updatedContent;
  }
  return await readLocalFile(fileName, 'utf8');
}

/**
 * A replacement of a pnpm catalog entry renames its key in `pnpm-workspace.yaml`.
 * The dependencies and overrides of the workspace which reference it with `catalog:` or `catalog:<name>` are renamed here too, keeping the reference, so that pnpm can still resolve them.
 * The renamed files are returned without being written to disk.
 */
export async function renamePnpmCatalogReferences(
  config: PostUpdateConfig<NpmManagerData>,
  packageFiles: AdditionalPackageFiles,
): Promise<PnpmCatalogReferenceFile[]> {
  const renames = getCatalogRenames(config);
  if (!renames.length) {
    return [];
  }
  const updatedContents = getUpdatedContents(config);
  const updatedFiles: PnpmCatalogReferenceFile[] = [];
  for (const { packageFile, deps } of coerceArray(packageFiles.npm)) {
    // pnpm resolves `catalog:` with the closest workspace file, with or without a lock file
    const workspaceFile = await findLocalSiblingOrParent(
      packageFile!,
      'pnpm-workspace.yaml',
    );
    const workspaceRenames = renames.filter(
      (rename) => rename.workspaceFile === workspaceFile,
    );
    if (!workspaceRenames.length) {
      continue;
    }
    // keeps other changes of the same file in this branch
    const originalContent = await readPackageFile(
      packageFile!,
      updatedContents,
    );
    if (!originalContent) {
      continue;
    }
    let content = originalContent;
    for (const rename of workspaceRenames) {
      for (const dep of coerceArray(deps)) {
        if (
          !referencingDepTypes.has(dep.depType!) ||
          !referencesCatalog(dep.currentValue, rename.catalogName)
        ) {
          continue;
        }
        const key = dep.managerData?.key ?? dep.depName!;
        const newKey = renameKey(key, rename);
        if (!newKey) {
          continue;
        }
        const newContent = updateDependency({
          fileContent: content,
          packageFile: packageFile!,
          upgrade: {
            depType: dep.depType,
            depName: key,
            newName: newKey,
            newValue: dep.currentValue!,
          },
        });
        if (!newContent) {
          logger.debug(
            { packageFile, depName: key },
            'Could not rename pnpm catalog reference',
          );
          continue;
        }
        content = newContent;
      }
    }
    if (content === originalContent) {
      continue;
    }
    logger.debug(`Renaming pnpm catalog references in ${packageFile}`);
    updatedFiles.push({
      type: 'addition',
      path: packageFile!,
      contents: content,
    });
  }
  return updatedFiles;
}
