import { z } from 'zod/v4';
import { logger } from '../../../logger/index.ts';
import { coerceObject } from '../../../util/object.ts';
import type { Catalog } from '../npm/extract/types.ts';

const CatalogDependencies = z.record(z.string(), z.string());
const NamedCatalogs = z.record(z.string(), CatalogDependencies);

type CatalogDependencies = z.infer<typeof CatalogDependencies>;

export interface CatalogScope {
  catalog?: unknown;
  catalogs?: Record<string, unknown>;
}

/**
 * Bun catalogs live at the top level of the root `package.json` or under its
 * `workspaces` object, and the default catalog can be written either as
 * `catalog` or as `catalogs.default`.
 *
 * Returns every definition of `catalogName` in precedence order: top level
 * before `workspaces`, and `catalog` before `catalogs.default`. The bun
 * manager's `updateDependency` resolves entries in the same order, so the
 * entry Renovate extracts is the entry it updates.
 */
export function getCatalogSources<T>(
  scopes: (CatalogScope | undefined)[],
  catalogName: string,
): T[] {
  const sources: unknown[] = [];
  for (const scope of scopes) {
    if (catalogName === 'default') {
      sources.push(scope?.catalog);
    }
    sources.push(scope?.catalogs?.[catalogName]);
  }
  return sources.filter((source): source is T => !!source);
}

export const BunCatalogs = z
  .object({
    catalog: CatalogDependencies.optional(),
    catalogs: NamedCatalogs.optional(),
    workspaces: z
      .object({
        catalog: CatalogDependencies.optional(),
        catalogs: NamedCatalogs.optional(),
      })
      .optional()
      .catch(undefined),
  })
  .transform(({ catalog, catalogs, workspaces }): Catalog[] => {
    const scopes: CatalogScope[] = [{ catalog, catalogs }];
    if (workspaces) {
      scopes.push(workspaces);
    }

    const names = new Set(['default']);
    for (const scope of scopes) {
      for (const name of Object.keys(coerceObject(scope.catalogs))) {
        names.add(name);
      }
    }

    const result: Catalog[] = [];
    for (const name of names) {
      const dependencies: CatalogDependencies = {};
      for (const source of getCatalogSources<CatalogDependencies>(
        scopes,
        name,
      )) {
        for (const [depName, value] of Object.entries(source)) {
          if (depName in dependencies) {
            logger.debug(
              { catalogName: name, depName },
              'Skipping duplicate bun catalog entry',
            );
            continue;
          }
          dependencies[depName] = value;
        }
      }
      if (Object.keys(dependencies).length) {
        result.push({ name, dependencies });
      }
    }
    return result;
  })
  .catch([]);
