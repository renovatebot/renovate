import { isNullOrUndefined, isPlainObject, isString } from '@sindresorhus/is';
import upath from 'upath';
import { logger } from '../../../../logger/index.ts';
import { readLocalFile } from '../../../../util/fs/index.ts';
import { coerceObject } from '../../../../util/object.ts';
import { parseSingleYaml } from '../../../../util/yaml.ts';
import type { PnpmWorkspaceFile } from '../schema.ts';
import type {
  PnpmIncludeClaims,
  PnpmIncludeResolution,
  PnpmIncludedWorkspaceSource,
} from './types.ts';

function isLocalIncludeSource(source: string): boolean {
  return source.startsWith('./') || source.startsWith('../');
}

function isYamlFileName(fileName: string): boolean {
  return fileName.endsWith('.yaml') || fileName.endsWith('.yml');
}

/** Convert the settings of an include source to a list, `null` if invalid. */
function toSettingsList(settings: unknown): string[] | null {
  if (!Array.isArray(settings)) {
    return null;
  }
  return settings.filter(isString);
}

function coerceStringRecord(
  value: unknown,
): Record<string, string> | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(value)) {
    if (!isString(val)) {
      return undefined;
    }
    result[key] = val;
  }
  return result;
}

function coerceCatalogsRecord(
  value: unknown,
): Record<string, Record<string, string>> | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const result: Record<string, Record<string, string>> = {};
  for (const [name, catalog] of Object.entries(value)) {
    const dependencies = coerceStringRecord(catalog);
    if (dependencies === undefined) {
      return undefined;
    }
    result[name] = dependencies;
  }
  return result;
}

function coercePackages(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  if (!value.every(isString)) {
    return undefined;
  }
  return value;
}

/**
 * Parse an included file, which may be empty or hold only comments.
 * Returns `null` for content which is not a YAML mapping.
 */
function parseIncludedFile(content: string): Record<string, unknown> | null {
  if (!content.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = parseSingleYaml(content);
  } catch {
    return null;
  }
  if (isNullOrUndefined(parsed)) {
    // a file with only comments
    return {};
  }
  if (!isPlainObject(parsed)) {
    return null;
  }
  return parsed;
}

/**
 * Resolve the local file sources of the `include` setting of a
 * `pnpm-workspace.yaml`.
 *
 * pnpm fails a workspace in which two sources claim the same setting, here the
 * first source wins and later claims are ignored.
 */
export async function resolvePnpmIncludes(
  workspaceYamlPath: string,
  include: Record<string, unknown>,
): Promise<PnpmIncludeResolution> {
  const claims: PnpmIncludeClaims = {
    defaultCatalog: false,
    catalogs: false,
    catalogNames: new Set(),
    overrides: false,
    packages: false,
  };
  const sources: PnpmIncludedWorkspaceSource[] = [];
  const owners = new Map<string, string>();

  for (const [source, settings] of Object.entries(include)) {
    if (!isLocalIncludeSource(source)) {
      logger.debug(`Skipping non-local pnpm include source: ${source}`);
      continue;
    }
    if (!isYamlFileName(source)) {
      logger.debug(
        `Skipping pnpm include source which is not a YAML file: ${source}`,
      );
      continue;
    }

    const fileName = upath.join(upath.dirname(workspaceYamlPath), source);
    if (fileName.startsWith('../')) {
      logger.debug(
        `Skipping pnpm include source outside the repository: ${source}`,
      );
      continue;
    }
    if (fileName === workspaceYamlPath) {
      logger.debug(
        `Skipping pnpm include source of the workspace file itself: ${source}`,
      );
      continue;
    }

    const isWildcard = settings === '*';
    const settingsList = isWildcard ? [] : toSettingsList(settings);
    if (settingsList === null) {
      logger.debug(
        `Skipping pnpm include source with invalid settings: ${source}`,
      );
      continue;
    }

    const content = await readLocalFile(fileName, 'utf8');
    if (content === null) {
      logger.debug(`Skipping missing pnpm include file: ${fileName}`);
      continue;
    }

    const file = parseIncludedFile(content);
    if (file === null) {
      logger.debug(`Skipping unparseable pnpm include file: ${fileName}`);
      continue;
    }

    const fileCatalog = coerceStringRecord(file.catalog);
    const fileCatalogs = coerceCatalogsRecord(file.catalogs);
    const fileOverrides = coerceStringRecord(file.overrides);
    const filePackages = coercePackages(file.packages);

    let claimsDefaultCatalog: boolean;
    let claimsCatalogsMap: boolean;
    const claimedCatalogNames = new Set<string>();
    let claimsOverrides: boolean;
    let claimsPackages: boolean;

    if (isWildcard) {
      claimsDefaultCatalog =
        fileCatalog !== undefined || fileCatalogs?.default !== undefined;
      claimsCatalogsMap = fileCatalogs !== undefined;
      for (const name of Object.keys(coerceObject(fileCatalogs))) {
        claimedCatalogNames.add(name);
      }
      claimsOverrides = fileOverrides !== undefined;
      claimsPackages = filePackages !== undefined;
    } else {
      claimsDefaultCatalog = false;
      claimsCatalogsMap = false;
      claimsOverrides = false;
      claimsPackages = false;
      for (const setting of settingsList) {
        if (setting === 'catalog' || setting === 'catalogs.default') {
          claimsDefaultCatalog = true;
        } else if (setting === 'catalogs') {
          claimsCatalogsMap = true;
        } else if (setting.startsWith('catalogs.')) {
          claimedCatalogNames.add(setting.slice('catalogs.'.length));
        } else if (setting === 'overrides') {
          claimsOverrides = true;
        } else if (setting === 'packages') {
          claimsPackages = true;
        }
        // other settings, such as policy selectors, are not supported
      }
    }

    const owned: PnpmIncludedWorkspaceSource = {
      fileName,
      ownsPackages: false,
    };

    if (
      claimsDefaultCatalog &&
      claimSetting(owners, 'the default catalog', source)
    ) {
      claims.defaultCatalog = true;
      if (fileCatalog !== undefined) {
        owned.catalog = fileCatalog;
      }
      if (fileCatalogs?.default !== undefined) {
        owned.catalogs = { default: fileCatalogs.default };
      }
    }

    if (claimsCatalogsMap && claimSetting(owners, 'the catalogs map', source)) {
      claims.catalogs = true;
      owned.catalogs = { ...owned.catalogs, ...fileCatalogs };
    } else {
      for (const name of claimedCatalogNames) {
        if (claimSetting(owners, `the ${name} catalog`, source)) {
          claims.catalogNames.add(name);
          if (fileCatalogs?.[name] !== undefined) {
            owned.catalogs = { ...owned.catalogs, [name]: fileCatalogs[name] };
          }
        }
      }
    }

    if (claimsOverrides && claimSetting(owners, 'overrides', source)) {
      claims.overrides = true;
      owned.overrides = fileOverrides;
    }

    if (claimsPackages && claimSetting(owners, 'packages', source)) {
      claims.packages = true;
      owned.ownsPackages = true;
      if (filePackages !== undefined) {
        owned.packages = filePackages;
      }
    }

    sources.push(owned);
  }

  return { claims, sources };
}

function claimSetting(
  owners: Map<string, string>,
  setting: string,
  source: string,
): boolean {
  const owner = owners.get(setting);
  if (owner !== undefined) {
    logger.debug(
      `Ignoring pnpm include source ${source} claiming ${setting}, which ${owner} already owns`,
    );
    return false;
  }
  owners.set(setting, source);
  return true;
}

/**
 * Remove the settings which `include` delegated to other files from the
 * extracted root `pnpm-workspace.yaml`, so that they are not extracted twice.
 */
export function sanitizeRootWorkspaceFile(
  workspaceFile: PnpmWorkspaceFile,
  claims: PnpmIncludeClaims,
): PnpmWorkspaceFile {
  if (
    !claims.defaultCatalog &&
    !claims.catalogs &&
    claims.catalogNames.size === 0 &&
    !claims.overrides
  ) {
    return workspaceFile;
  }

  const sanitized: PnpmWorkspaceFile = { ...workspaceFile };
  if (claims.defaultCatalog) {
    delete sanitized.catalog;
    removeRootCatalog(sanitized, 'default');
  }
  if (claims.catalogs) {
    delete sanitized.catalogs;
  } else {
    for (const name of claims.catalogNames) {
      removeRootCatalog(sanitized, name);
    }
  }
  if (claims.overrides) {
    delete sanitized.overrides;
  }
  return sanitized;
}

function removeRootCatalog(
  workspaceFile: PnpmWorkspaceFile,
  name: string,
): void {
  const { catalogs } = workspaceFile;
  if (catalogs?.[name] === undefined) {
    return;
  }
  const remaining = { ...catalogs };
  delete remaining[name];
  if (Object.keys(remaining).length === 0) {
    delete workspaceFile.catalogs;
  } else {
    workspaceFile.catalogs = remaining;
  }
}

/**
 * Merge the `packages` globs of the root `pnpm-workspace.yaml` with the ones of
 * the file which owns them.
 */
export function mergePnpmWorkspacePackages(
  rootPackages: string[] | undefined,
  resolution: PnpmIncludeResolution,
): string[] | undefined {
  if (!resolution.claims.packages) {
    return rootPackages;
  }
  const owner = resolution.sources.find((source) => source.ownsPackages);
  return owner?.packages;
}
