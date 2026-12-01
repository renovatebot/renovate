import { isPlainObject } from '@sindresorhus/is';
import { weave } from 'jsonc-weaver';
import { logger } from '../../../logger/index.ts';
import { regEx } from '../../../util/regex.ts';
import { BUN_CATALOG_DEPENDENCY } from '../npm/extract/common/catalogs.ts';
import type { NpmManagerData } from '../npm/types.ts';
import {
  getNewGitValue,
  getNewNpmAliasValue,
} from '../npm/update/dependency/common.ts';
import { updateDependency as npmUpdateDependency } from '../npm/update/index.ts';
import type { UpdateDependencyConfig } from '../types.ts';
import { type CatalogScope, getCatalogSources } from './schema.ts';

const bunCatalogRe = regEx(
  `^${RegExp.escape(BUN_CATALOG_DEPENDENCY)}\\.(?<catalogName>.+)$`,
);

function toCatalogScope(value: unknown): CatalogScope | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const { catalog, catalogs } = value;
  return { catalog, catalogs: isPlainObject(catalogs) ? catalogs : undefined };
}

/**
 * Returns the catalog object containing `depName`, searching catalog
 * definitions in the same precedence order the extractor uses.
 */
function findCatalogWithDep(
  parsedContents: Record<string, unknown>,
  catalogName: string,
  depName: string,
): Record<PropertyKey, unknown> | null {
  const scopes = [
    toCatalogScope(parsedContents.workspaces),
    toCatalogScope(parsedContents),
  ];
  for (const catalog of getCatalogSources<unknown>(scopes, catalogName)) {
    if (isPlainObject(catalog) && depName in catalog) {
      return catalog;
    }
  }
  return null;
}

/**
 * Renames `oldKey` to `newKey` in place, keeping the key's position so the
 * woven output keeps the original property order.
 */
function renameKey(
  object: Record<PropertyKey, unknown>,
  oldKey: string,
  newKey: string,
): void {
  const entries = Object.entries(object);
  for (const [key] of entries) {
    delete object[key];
  }
  for (const [key, value] of entries) {
    object[key === oldKey ? newKey : key] = value;
  }
}

export function updateDependency(
  config: UpdateDependencyConfig<NpmManagerData>,
): string | null {
  const { fileContent, upgrade } = config;
  const { depType, depName } = upgrade;

  const catalogName = bunCatalogRe.exec(depType ?? '')?.groups?.catalogName;
  if (!catalogName) {
    return npmUpdateDependency(config);
  }

  let { newValue } = upgrade;
  newValue = getNewGitValue(upgrade) ?? newValue;
  newValue = getNewNpmAliasValue(newValue, upgrade) ?? newValue;

  if (!depName || !newValue) {
    logger.debug('Missing depName or newValue for bun catalog update');
    return null;
  }

  logger.debug(`bun.updateDependency(): ${depType}.${depName} = ${newValue}`);

  try {
    const parsedContents: Record<string, unknown> = JSON.parse(fileContent);
    const catalog = findCatalogWithDep(parsedContents, catalogName, depName);
    if (!catalog) {
      logger.debug({ catalogName, depName }, 'Bun catalog entry not found');
      return null;
    }
    const newName =
      upgrade.newName && upgrade.newName !== depName
        ? upgrade.newName
        : undefined;
    if (!newName && catalog[depName] === newValue) {
      logger.trace('Version is already updated');
      return fileContent;
    }
    if (newName) {
      renameKey(catalog, depName, newName);
    }
    catalog[newName ?? depName] = newValue;
    return weave(fileContent, parsedContents);
  } catch (err) {
    logger.debug({ err }, 'Error updating bun catalog dependency');
    return null;
  }
}
