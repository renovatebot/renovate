import { parsePkgAndParentSelector } from '@pnpm/parse-overrides';
import { isString } from '@sindresorhus/is';
import { dequal } from 'dequal';
import { weave } from 'jsonc-weaver';
import upath from 'upath';
import { logger } from '../../../../logger/index.ts';
import { coerceArray } from '../../../../util/array.ts';
import {
  getParentDir,
  getSiblingFileName,
  readLocalFile,
} from '../../../../util/fs/index.ts';
import { coerceObject } from '../../../../util/object.ts';
import { replaceAt } from '../../../../util/string.ts';
import { parseSingleYaml } from '../../../../util/yaml.ts';
import type { PostUpdateConfig, Upgrade } from '../../types.ts';
import { PNPM_CATALOG_DEPENDENCY } from '../extract/common/catalogs.ts';
import type { PnpmCatalogs } from '../schema.ts';
import type { NpmManagerData } from '../types.ts';
import { changePnpmWorkspaceOverride } from '../update/dependency/pnpm.ts';
import type {
  AdditionalPackageFiles,
  PnpmCatalogReferenceFile,
} from './types.ts';

const catalogDepTypePrefix = `${PNPM_CATALOG_DEPENDENCY}.`;

const dependencySections = [
  ['dependencies'],
  ['devDependencies'],
  ['optionalDependencies'],
  ['peerDependencies'],
];
const overrideSections = [['resolutions'], ['pnpm', 'overrides']];

const catalogsFileNames = [
  'pnpm-workspace.yaml',
  '.yarnrc.yml',
  // bun
  'package.json',
];

type Section = Record<string, unknown>;

interface CatalogsFile extends PnpmCatalogs {
  workspaces?: PnpmCatalogs;
}

interface CatalogRename {
  catalogName: string;
  depName: string;
  newName: string;
  workspaceFile: string;
}

interface ReferenceChange {
  key: string;
  newKey: string;
  value: string;
  newValue: string;
}

function referencesCatalog(value: unknown, catalogName: string): boolean {
  return (
    isString(value) &&
    value.startsWith('catalog:') &&
    (value.slice('catalog:'.length).trim() || 'default') === catalogName
  );
}

/**
 * Renames the package which `key` selects, where an override key can have a parent and a range, e.g. `parent>foo@1`.
 * Returns `null` if `key` selects another package.
 */
function renameKey(
  key: string,
  { depName, newName }: CatalogRename,
): string | null {
  const selector = key.trim();
  let targetPkg: ReturnType<typeof parsePkgAndParentSelector>['targetPkg'];
  try {
    ({ targetPkg } = parsePkgAndParentSelector(selector));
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
  const parent = selector.slice(
    0,
    selector.length - depName.length - range.length,
  );
  return `${parent}${newName}${range}`;
}

/**
 * Returns the changes of the entries in `section` which reference the renamed catalog entry.
 * An override can also reference it with `$name`, which pnpm replaces with the value of `name` in `directDeps`.
 */
function getReferenceChanges(
  section: Section,
  rename: CatalogRename,
  directDeps: Section = {},
): ReferenceChange[] {
  const changes: ReferenceChange[] = [];
  for (const [key, value] of Object.entries(section)) {
    if (!isString(value)) {
      continue;
    }
    const resolvedValue = value.startsWith('$')
      ? directDeps[value.slice(1)]
      : value;
    if (!referencesCatalog(resolvedValue, rename.catalogName)) {
      continue;
    }
    const newKey = renameKey(key, rename) ?? key;
    const newValue =
      value === `$${rename.depName}` ? `$${rename.newName}` : value;
    if (newKey !== key || newValue !== value) {
      changes.push({ key, newKey, value, newValue });
    }
  }
  return changes;
}

function getSection(packageJson: Section, path: string[]): Section {
  let section = packageJson;
  for (const key of path) {
    section = coerceObject(section[key] as Section | undefined);
  }
  return section;
}

/**
 * Returns the direct dependencies which an override can reference with `$name`, with the same precedence as pnpm.
 */
function getDirectDeps(packageJson: Section): Section {
  return {
    ...getSection(packageJson, ['devDependencies']),
    ...getSection(packageJson, ['dependencies']),
    ...getSection(packageJson, ['optionalDependencies']),
  };
}

/**
 * Applies `mapEntry` to the entries of the section at `path` of a `package.json`, where `null` removes an entry.
 */
function mapSection(
  content: string,
  path: string[],
  mapEntry: (key: string, value: unknown) => [string, unknown] | null,
): Section {
  const packageJson: Section = JSON.parse(content);
  const section = getSection(packageJson, path);
  for (const [key, value] of Object.entries(section)) {
    // adds all entries again to keep their order
    delete section[key];
    const entry = mapEntry(key, value);
    if (entry) {
      section[entry[0]] = entry[1];
    }
  }
  return packageJson;
}

/**
 * Replaces the string `oldValue` with `newValue` where this results in `expected`, keeping the formatting.
 */
function replaceJsonString(
  content: string,
  oldValue: string,
  newValue: string,
  expected: Section,
): string {
  const oldString = JSON.stringify(oldValue);
  let index = content.indexOf(oldString);
  while (index !== -1) {
    const newContent = replaceAt(
      content,
      index,
      oldString,
      JSON.stringify(newValue),
    );
    if (dequal(expected, JSON.parse(newContent))) {
      return newContent;
    }
    index = content.indexOf(oldString, index + 1);
  }
  // the string is escaped in another way
  return weave(content, expected);
}

function changePackageJsonEntry(
  content: string,
  path: string[],
  { key, newKey, value, newValue }: ReferenceChange,
): string {
  let newContent = content;
  if (newKey !== key) {
    if (Object.hasOwn(getSection(JSON.parse(content), path), newKey)) {
      const expected = mapSection(content, path, (k, v) =>
        k === key ? null : [k, v],
      );
      return weave(content, expected);
    }
    const expected = mapSection(content, path, (k, v) => [
      k === key ? newKey : k,
      v,
    ]);
    newContent = replaceJsonString(newContent, key, newKey, expected);
  }
  if (newValue !== value) {
    const expected = mapSection(newContent, path, (k, v) => [
      k,
      k === newKey ? newValue : v,
    ]);
    newContent = replaceJsonString(newContent, value, newValue, expected);
  }
  return newContent;
}

function renameInPackageJson(content: string, rename: CatalogRename): string {
  const packageJson: Section = JSON.parse(content);
  const directDeps = getDirectDeps(packageJson);
  let newContent = content;
  for (const path of [...dependencySections, ...overrideSections]) {
    const changes = getReferenceChanges(
      getSection(packageJson, path),
      rename,
      overrideSections.includes(path) ? directDeps : undefined,
    );
    for (const change of changes) {
      newContent = changePackageJsonEntry(newContent, path, change);
    }
  }
  return newContent;
}

function renameInWorkspaceFile(
  content: string,
  rename: CatalogRename,
  directDeps: Section,
): string {
  let newContent = content;
  const { overrides } = parseSingleYaml<{ overrides?: Section }>(content);
  const changes = getReferenceChanges(
    coerceObject(overrides),
    rename,
    directDeps,
  );
  for (const { key, newKey, value, newValue } of changes) {
    newContent =
      changePnpmWorkspaceOverride(newContent, key, {
        newName: newKey,
        newValue: newValue === value ? undefined : newValue,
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

/**
 * Returns the content of `fileName` with the changes of this branch, and keeps it in `contents`.
 */
async function readFile(
  fileName: string,
  contents: Map<string, string>,
): Promise<string | null> {
  const updatedContent = contents.get(fileName);
  if (updatedContent) {
    return updatedContent;
  }
  const content = await readLocalFile(fileName, 'utf8');
  if (content) {
    contents.set(fileName, content);
  }
  return content;
}

/**
 * Whether the catalog `catalogName` in `content` has an entry `depName`.
 * The content is a `pnpm-workspace.yaml`, a `.yarnrc.yml` or the `package.json` of a bun workspace.
 */
function hasCatalogEntry(
  fileName: string,
  content: string | null,
  catalogName: string,
  depName: string,
): boolean {
  if (!content) {
    return false;
  }
  try {
    const config = coerceObject(
      fileName.endsWith('.json')
        ? (JSON.parse(content) as CatalogsFile)
        : parseSingleYaml<CatalogsFile>(content),
    );
    return [config, coerceObject(config.workspaces)].some(
      ({ catalog, catalogs }) => {
        const defaultCatalog = catalogName === 'default' ? catalog : undefined;
        const entries = catalogs?.[catalogName] ?? defaultCatalog;
        return isString(entries?.[depName]);
      },
    );
  } catch (err) {
    logger.debug({ err, fileName }, 'Could not parse catalogs');
    return false;
  }
}

/**
 * Returns the catalog entries which have their new name in the final `pnpm-workspace.yaml` of this branch.
 * An upgrade does not always rename its entry, e.g. if it adds an alias or if an artifact replaces the file.
 */
async function getCatalogRenames(
  config: PostUpdateConfig<NpmManagerData>,
  contents: Map<string, string>,
): Promise<CatalogRename[]> {
  const renames: CatalogRename[] = [];
  for (const upgrade of config.upgrades) {
    const { packageFile } = upgrade;
    if (!isPnpmCatalogRename(upgrade) || !packageFile) {
      continue;
    }
    const catalogName = upgrade.depType!.slice(catalogDepTypePrefix.length);
    const depName = upgrade.depName!;
    const newName = upgrade.newName!;
    const content = await readFile(packageFile, contents);
    if (
      hasCatalogEntry(packageFile, content, catalogName, newName) &&
      !hasCatalogEntry(packageFile, content, catalogName, depName)
    ) {
      renames.push({
        catalogName,
        depName,
        newName,
        workspaceFile: packageFile,
      });
    }
  }
  return renames;
}

/**
 * Whether the `catalog:` references in `packageFile` resolve to the renamed catalog entry.
 * This is the closest one, as a directory can have its own workspace of any package manager, or a `pnpm-workspace.yaml` for other settings only.
 * A yarn or bun catalog next to the renamed one takes precedence, as its entry keeps the old name.
 */
async function usesRenamedEntry(
  packageFile: string,
  { catalogName, depName, workspaceFile }: CatalogRename,
  renames: CatalogRename[],
  contents: Map<string, string>,
): Promise<boolean> {
  const workspaceDir = getParentDir(workspaceFile);
  let dir = getParentDir(packageFile);
  const dirs = [dir];
  while (dir !== workspaceDir) {
    if (!dir) {
      return false;
    }
    dir = getParentDir(dir);
    dirs.push(dir);
  }
  for (const currentDir of dirs) {
    for (const name of catalogsFileNames) {
      const fileName = upath.join(currentDir, name);
      if (fileName === workspaceFile) {
        continue;
      }
      const isRenamedHere = renames.some(
        (other) =>
          other.workspaceFile === fileName &&
          other.catalogName === catalogName &&
          other.depName === depName,
      );
      if (isRenamedHere) {
        return false;
      }
      const content = await readFile(fileName, contents);
      if (hasCatalogEntry(fileName, content, catalogName, depName)) {
        return false;
      }
    }
  }
  return true;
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
  const packageFileNames = coerceArray(packageFiles.npm).map(
    (file) => file.packageFile!,
  );
  // the content of an artifact or updated package file keeps its other changes in this branch
  const contents = getUpdatedContents(config);
  const renames = await getCatalogRenames(config, contents);
  const renamedFiles = new Set<string>();
  for (const rename of renames) {
    const { workspaceFile } = rename;
    const rootPackageFile = getSiblingFileName(workspaceFile, 'package.json');
    let rootDirectDeps: Section = {};
    if (packageFileNames.includes(rootPackageFile)) {
      const isRootRenamed = await usesRenamedEntry(
        rootPackageFile,
        rename,
        renames,
        contents,
      );
      if (isRootRenamed) {
        const rootContent = await readFile(rootPackageFile, contents);
        // read before the root package.json is renamed below
        rootDirectDeps = getDirectDeps(JSON.parse(rootContent ?? '{}'));
      }
    }

    for (const packageFile of packageFileNames) {
      const isWorkspaceFile = packageFile === workspaceFile;
      if (!isWorkspaceFile) {
        // the npm manager extracts `.yarnrc.yml` and other `pnpm-workspace.yaml` files too
        if (!packageFile.endsWith('package.json')) {
          continue;
        }
        if (!(await usesRenamedEntry(packageFile, rename, renames, contents))) {
          continue;
        }
      }
      const content = await readFile(packageFile, contents);
      if (!content) {
        continue;
      }
      const newContent = isWorkspaceFile
        ? renameInWorkspaceFile(content, rename, rootDirectDeps)
        : renameInPackageJson(content, rename);
      if (newContent !== content) {
        logger.debug(`Renaming pnpm catalog references in ${packageFile}`);
        contents.set(packageFile, newContent);
        renamedFiles.add(packageFile);
      }
    }
  }
  return packageFileNames
    .filter((packageFile) => renamedFiles.has(packageFile))
    .map((path) => ({
      type: 'addition',
      path,
      contents: contents.get(path)!,
    }));
}
