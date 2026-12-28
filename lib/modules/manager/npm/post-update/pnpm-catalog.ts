import { parsePkgAndParentSelector } from '@pnpm/parse-overrides';
import { dequal } from 'dequal';
import { logger } from '../../../../logger/index.ts';
import { coerceArray } from '../../../../util/array.ts';
import {
  findLocalSiblingOrParent,
  readLocalFile,
} from '../../../../util/fs/index.ts';
import { coerceObject } from '../../../../util/object.ts';
import { replaceAt } from '../../../../util/string.ts';
import { parseSingleYaml } from '../../../../util/yaml.ts';
import type { PostUpdateConfig, Upgrade } from '../../types.ts';
import { pnpmWorkspaceOverrides } from '../dep-types.ts';
import { PNPM_CATALOG_DEPENDENCY } from '../extract/common/catalogs.ts';
import type { NpmManagerData } from '../types.ts';
import { updatePnpmWorkspaceDependency } from '../update/dependency/pnpm.ts';
import type {
  AdditionalPackageFiles,
  PnpmCatalogReferenceFile,
} from './types.ts';

const catalogDepTypePrefix = `${PNPM_CATALOG_DEPENDENCY}.`;

const packageJsonSections = [
  ['dependencies'],
  ['devDependencies'],
  ['optionalDependencies'],
  ['peerDependencies'],
  ['resolutions'],
  ['pnpm', 'overrides'],
];

type Section = Record<string, unknown>;

interface CatalogRename {
  catalogName: string;
  depName: string;
  newName: string;
  workspaceFile: string;
}

function referencesCatalog(value: unknown, catalogName: string): boolean {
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
  let targetPkg: ReturnType<typeof parsePkgAndParentSelector>['targetPkg'];
  try {
    ({ targetPkg } = parsePkgAndParentSelector(key));
  } catch {
    // not a valid pnpm selector
    return null;
  }
  if (targetPkg.name !== depName) {
    return null;
  }
  // the target is at the end of the key, after its parent
  const range =
    targetPkg.bareSpecifier === undefined ? '' : `@${targetPkg.bareSpecifier}`;
  const parent = key.slice(0, key.length - depName.length - range.length);
  return `${parent}${newName}${range}`;
}

/**
 * Returns the old and new keys of the entries in `section` which reference the renamed catalog entry, except if the new key exists already.
 */
function getRenamedKeys(
  section: Section,
  rename: CatalogRename,
): [string, string][] {
  const keys: [string, string][] = [];
  for (const [key, value] of Object.entries(section)) {
    if (!referencesCatalog(value, rename.catalogName)) {
      continue;
    }
    const newKey = renameKey(key, rename);
    if (!newKey) {
      continue;
    }
    if (newKey in section) {
      logger.debug(
        `Not renaming pnpm catalog reference ${key}, as ${newKey} exists already`,
      );
      continue;
    }
    keys.push([key, newKey]);
  }
  return keys;
}

function getSection(packageJson: Section, path: string[]): Section {
  let section = packageJson;
  for (const key of path) {
    section = coerceObject(section[key] as Section | undefined);
  }
  return section;
}

/**
 * Renames `key` in the section at `path` of a `package.json`, keeping its formatting.
 */
function renamePackageJsonKey(
  content: string,
  path: string[],
  key: string,
  newKey: string,
): string {
  const expected: Section = JSON.parse(content);
  const section = getSection(expected, path);
  section[newKey] = section[key];
  delete section[key];

  const oldString = JSON.stringify(key);
  let index = content.indexOf(oldString);
  while (index !== -1) {
    const newContent = replaceAt(
      content,
      index,
      oldString,
      JSON.stringify(newKey),
    );
    if (dequal(expected, JSON.parse(newContent))) {
      return newContent;
    }
    index = content.indexOf(oldString, index + 1);
  }
  logger.debug(`Could not rename pnpm catalog reference ${key}`);
  return content;
}

function renameInPackageJson(content: string, rename: CatalogRename): string {
  let newContent = content;
  for (const path of packageJsonSections) {
    const section = getSection(JSON.parse(content), path);
    for (const [key, newKey] of getRenamedKeys(section, rename)) {
      newContent = renamePackageJsonKey(newContent, path, key, newKey);
    }
  }
  return newContent;
}

function renameInWorkspaceFile(content: string, rename: CatalogRename): string {
  let newContent = content;
  const { overrides } = parseSingleYaml<{ overrides?: Section }>(content);
  for (const [key, newKey] of getRenamedKeys(coerceObject(overrides), rename)) {
    newContent =
      updatePnpmWorkspaceDependency({
        fileContent: newContent,
        packageFile: rename.workspaceFile,
        // without a new value, only the key is changed
        upgrade: {
          depType: pnpmWorkspaceOverrides,
          depName: key,
          newName: newKey,
        },
      }) ?? newContent;
  }
  return newContent;
}

export function isPnpmCatalogRename({
  depType,
  depName,
  newName,
}: Upgrade<NpmManagerData>): boolean {
  return (
    !!depType?.startsWith(catalogDepTypePrefix) &&
    !!depName &&
    !!newName &&
    newName !== depName
  );
}

function getCatalogRenames(
  config: PostUpdateConfig<NpmManagerData>,
): CatalogRename[] {
  const updatedFiles = new Set(
    config.updatedPackageFiles?.map((file) => file.path),
  );
  const renames: CatalogRename[] = [];
  for (const upgrade of config.upgrades) {
    const { packageFile } = upgrade;
    if (
      !isPnpmCatalogRename(upgrade) ||
      // only follow catalog entries which were renamed in this update
      !packageFile ||
      !updatedFiles.has(packageFile)
    ) {
      continue;
    }
    renames.push({
      catalogName: upgrade.depType!.slice(catalogDepTypePrefix.length),
      depName: upgrade.depName!,
      newName: upgrade.newName!,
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
  for (const file of coerceArray(packageFiles.npm)) {
    const packageFile = file.packageFile!;
    const isWorkspaceFile = packageFile.endsWith('pnpm-workspace.yaml');
    // the npm manager extracts `.yarnrc.yml` files too
    if (!isWorkspaceFile && !packageFile.endsWith('json')) {
      continue;
    }
    // pnpm resolves `catalog:` with the closest workspace file, with or without a lock file
    const workspaceFile = await findLocalSiblingOrParent(
      packageFile,
      'pnpm-workspace.yaml',
    );
    const workspaceRenames = renames.filter(
      (rename) => rename.workspaceFile === workspaceFile,
    );
    if (!workspaceRenames.length) {
      continue;
    }
    // keeps other changes of the same file in this branch
    const originalContent = await readPackageFile(packageFile, updatedContents);
    if (!originalContent) {
      continue;
    }
    let content = originalContent;
    for (const rename of workspaceRenames) {
      content = isWorkspaceFile
        ? renameInWorkspaceFile(content, rename)
        : renameInPackageJson(content, rename);
    }
    if (content === originalContent) {
      continue;
    }
    logger.debug(`Renaming pnpm catalog references in ${packageFile}`);
    updatedFiles.push({
      type: 'addition',
      path: packageFile,
      contents: content,
    });
  }
  return updatedFiles;
}
