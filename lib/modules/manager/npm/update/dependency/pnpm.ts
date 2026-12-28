import { isString } from '@sindresorhus/is';
import type { Document } from 'yaml';
import {
  CST,
  isAlias,
  isCollection,
  isPair,
  isScalar,
  parseDocument,
} from 'yaml';
import { logger } from '../../../../../logger/index.ts';
import type { UpdateDependencyConfig } from '../../../types.ts';
import { pnpmWorkspaceOverrides } from '../../dep-types.ts';
import { PnpmWorkspaceFile } from '../../schema.ts';
import { getNewGitValue, getNewNpmAliasValue } from './common.ts';

export function updatePnpmWorkspaceDependency({
  fileContent,
  upgrade,
}: UpdateDependencyConfig): string | null {
  const { depType, depName } = upgrade;

  const catalogName = depType?.split('.').at(-1);

  // should never happen
  if (!isString(catalogName) && depType !== pnpmWorkspaceOverrides) {
    logger.error(
      'No catalogName or override was found; this is likely an extraction error.',
    );
    return null;
  }

  let { newValue } = upgrade;

  newValue = getNewGitValue(upgrade) ?? newValue;
  newValue = getNewNpmAliasValue(newValue, upgrade) ?? newValue;

  logger.trace(
    `npm.updatePnpmWorkspaceDependency(): ${depType}:${depName} = ${newValue}`,
  );

  let document: Document;
  let parsedContents: PnpmWorkspaceFile;

  try {
    // In order to preserve the original formatting as much as possible, we want
    // manipulate the CST directly. Using the AST (the result of parseDocument)
    // does not guarantee that formatting would be the same after
    // stringification. However, the CST is more annoying to query for certain
    // values. Thus, we use both an annotated AST and a JS representation; the
    // former for manipulation, and the latter for querying/validation.
    document = parseDocument(fileContent, { keepSourceTokens: true });
    parsedContents = PnpmWorkspaceFile.parse(fileContent);
  } catch (err) {
    logger.debug({ err }, 'Could not parse pnpm-workspace YAML file.');
    return null;
  }

  // In pnpm-workspace.yaml, the default catalog can be either `catalog` or
  // `catalog.default`, but not both (pnpm throws outright with a config error).
  // Thus, we must check which entry is being used, to reference it from / set
  // it in the right place.
  const usesImplicitDefaultCatalog = parsedContents.catalog !== undefined;
  const isCatalogUpdate = catalogName && depType !== pnpmWorkspaceOverrides;

  let oldVersion: string | undefined;
  if (isCatalogUpdate) {
    if (catalogName === 'default' && usesImplicitDefaultCatalog) {
      oldVersion = parsedContents.catalog?.[depName!];
    } else {
      oldVersion = parsedContents.catalogs?.[catalogName]?.[depName!];
    }
  } else {
    oldVersion = parsedContents.overrides?.[depName!];
  }

  let { newName } = upgrade;
  if (isCatalogUpdate && newName && upgrade.replacementApproach === 'alias') {
    newValue = `npm:${newName}@${upgrade.newValue}`;
    newName = undefined;
  }

  const isCatalogRename = !!isCatalogUpdate && !!newName && newName !== depName;
  if (oldVersion === newValue && !isCatalogRename) {
    logger.trace('Version is already updated');
    return fileContent;
  }

  // Update the value
  const path = isCatalogUpdate
    ? getDepPath({
        depName: depName!,
        catalogName,
        usesImplicitDefaultCatalog,
      })
    : ['overrides', depName!];

  return changeWorkspaceFile(fileContent, document, path, {
    newValue,
    newName,
    // a second entry with the same name would make the file invalid
    dropIfExists: isCatalogRename,
  });
}

/**
 * Changes the name and/or the value of an override in a `pnpm-workspace.yaml`, or removes it if `newName` exists already.
 * Returns `null` if it cannot be changed.
 */
export function changePnpmWorkspaceOverride(
  fileContent: string,
  name: string,
  change: { newName: string; newValue?: string },
): string | null {
  const document = parseDocument(fileContent, { keepSourceTokens: true });
  return changeWorkspaceFile(fileContent, document, ['overrides', name], {
    ...change,
    dropIfExists: change.newName !== name,
    followAliases: true,
  });
}

interface EntryChange {
  newName?: string;
  newValue?: string;
  /** Removes the entry if another one is named `newName` */
  dropIfExists?: boolean;
  /** Changes the entry of an aliased map where it is defined, and replaces an aliased value */
  followAliases?: boolean;
}

function changeWorkspaceFile(
  fileContent: string,
  document: Document,
  path: string[],
  change: EntryChange,
): string | null {
  /* v8 ignore if -- this should not happen in practice, but we must satisfy the types */
  if (!document.contents?.srcToken) {
    return null;
  }

  // The root map token excludes comments before the first key and after the
  // last entry, so keep those bytes verbatim.
  const mapToken = document.contents.srcToken;
  const head = fileContent.slice(0, mapToken.offset);
  const tail = fileContent.slice(
    mapToken.offset + CST.stringify(mapToken).length,
  );

  const modifiedDocument = changeDependencyIn(document, path, change);

  if (!modifiedDocument) {
    // Case where we are explicitly unable to substitute the key/value, for
    // example if the value was an alias.
    return null;
  }

  return head + CST.stringify(mapToken) + tail;
}

/**
 * Change the scalar name and/or value of a collection item in a YAML document,
 * while keeping formatting consistent. Mutates the given document.
 */
function changeDependencyIn(
  document: Document,
  path: string[],
  { newName, newValue, dropIfExists, followAliases }: EntryChange,
): Document | null {
  const parentPath = path.slice(0, -1);
  const relevantItemKey = path.at(-1);

  let parentNode = document.getIn(parentPath);
  if (followAliases && isAlias(parentNode)) {
    parentNode = parentNode.resolve(document);
  }

  if (!parentNode || !isCollection(parentNode)) {
    return null;
  }

  const relevantNode = parentNode.items.find(
    (item) =>
      isPair(item) && isScalar(item.key) && item.key.value === relevantItemKey,
  );

  if (!relevantNode || !isPair(relevantNode)) {
    return null;
  }

  if (dropIfExists && newName && parentNode.has(newName)) {
    if (isScalar(relevantNode.value) && relevantNode.value.anchor) {
      // an alias can reference the value
      return null;
    }
    /* v8 ignore if -- a parsed map always has the source tokens of its items */
    if (!removeItem(parentNode.srcToken, relevantNode.srcToken)) {
      return null;
    }
    return document;
  }

  if (newName) {
    /* v8 ignore if -- the try..catch block above already throws if a key is an alias */
    if (!CST.isScalar(relevantNode.srcToken?.key)) {
      return null;
    }
    CST.setScalarValue(relevantNode.srcToken.key, newName);
  }

  // v8 ignore else -- TODO: add test #40625
  if (newValue) {
    // We only support scalar values when substituting. This explicitly avoids
    // substituting aliases, since those can be resolved from a shared location,
    // and replacing either the referrent anchor or the alias would be wrong in
    // the general case. We leave this up to the user, e.g. via a Regex custom
    // manager.
    // With `followAliases`, only this use of the alias is replaced.
    const valueToken = relevantNode.srcToken?.value;
    const canReplaceAlias = followAliases && isAlias(relevantNode.value);
    const canReplace = CST.isScalar(valueToken) || canReplaceAlias;
    if (!valueToken || !canReplace) {
      return null;
    }
    CST.setScalarValue(valueToken, newValue);
  }

  return document;
}

/**
 * Removes `item` from the source tokens of a map.
 */
function removeItem(
  map: CST.Token | undefined,
  item: CST.CollectionItem | undefined,
): boolean {
  /* v8 ignore if -- a parsed map always has the source tokens of its items */
  if (!map || !('items' in map) || !item) {
    return false;
  }
  const items: CST.CollectionItem[] = map.items;
  const index = items.indexOf(item);
  items.splice(index, 1);
  if (index === 0) {
    // the first item has no comma or indentation
    const { start } = items[0];
    while (start[0]?.type === 'space' || start[0]?.type === 'comma') {
      start.shift();
    }
    if (item.start[0]?.type === 'space') {
      start.unshift(item.start[0]);
    }
  }
  return true;
}

function getDepPath({
  catalogName,
  depName,
  usesImplicitDefaultCatalog,
}: {
  usesImplicitDefaultCatalog: boolean;
  catalogName: string;
  depName: string;
}): string[] {
  if (catalogName === 'default' && usesImplicitDefaultCatalog) {
    return ['catalog', depName];
  }
  return ['catalogs', catalogName, depName];
}
