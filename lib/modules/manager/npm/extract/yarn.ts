import { isString } from '@sindresorhus/is';
import { parseSyml } from '@yarnpkg/parsers';
import { logger } from '../../../../logger/index.ts';
import {
  getSiblingFileName,
  localPathExists,
  readLocalFile,
} from '../../../../util/fs/index.ts';
import { regEx } from '../../../../util/regex.ts';
import { ensureTrailingSlash } from '../../../../util/url.ts';
import type { PackageFileContent } from '../../types.ts';
import type { YarnCatalogs } from '../schema.ts';
import type { NpmManagerData } from '../types.ts';
import { extractCatalogDeps } from './common/catalogs.ts';
import type { Catalog, LockFile } from './types.ts';

// Mirrors Yarn's structUtils.parseDescriptor in non-strict mode. `.` is spelled
// out because RE2 only excludes `\n` while JavaScript excludes all line
// terminators.
const descriptorRegex = regEx(
  /^(?:@(?<scope>[^/]+?)\/)?(?<name>[^@/]+?)(?:@(?<range>[^\n\r\u2028\u2029]+))?$/,
);

/**
 * Mirrors Yarn's structUtils.parseRange, which splits
 * `<protocol>:<source>#<selector>::<params>`. The range never contains line
 * terminators, so Yarn's check for them cannot fail here.
 */
function splitRange(range: string): {
  source: string;
  selector: string | undefined;
} {
  // skip the protocol, which ends at the first `:` unless a `#` comes first
  const colon = range.indexOf(':');
  const hasProtocol = colon !== -1 && !range.slice(0, colon).includes('#');
  const rest = hasProtocol ? range.slice(colon + 1) : range;

  // the source runs until `#` or `::`
  let sourceEnd = 0;
  while (
    sourceEnd < rest.length &&
    rest[sourceEnd] !== '#' &&
    !rest.startsWith('::', sourceEnd)
  ) {
    sourceEnd += 1;
  }
  const source = rest.slice(0, sourceEnd);

  // the selector runs until `::`, the params after it are ignored
  let selector: string | undefined;
  let paramsStart = sourceEnd;
  if (rest[sourceEnd] === '#') {
    paramsStart = rest.indexOf('::', sourceEnd + 1);
    if (paramsStart === -1) {
      paramsStart = rest.length;
    }
    selector = rest.slice(sourceEnd + 1, paramsStart);
  }
  return { source, selector };
}

function parseDescriptor(entry: string): {
  packageName: string;
  selector: string;
} {
  const groups = descriptorRegex.exec(entry)?.groups;
  if (!groups || groups.scope?.startsWith('@') || groups.range === 'unknown') {
    throw new Error(`Invalid descriptor (${entry})`);
  }
  // a missing range falls back to `unknown`, like in Yarn
  const range = groups.range ?? 'unknown';
  const parts = splitRange(range);
  // Yarn decodes the source too, so a malformed escape in it is an error even
  // though a selector after `#` takes precedence
  const source = decodeURIComponent(parts.source);
  const selector =
    parts.selector === undefined ? source : decodeURIComponent(parts.selector);
  const { scope, name } = groups;
  return {
    packageName: scope ? `@${scope}/${name}` : name,
    selector,
  };
}

// Yarn's boolean settings accept these spellings for false, and the
// .yarnrc.yml parser returns all scalars as strings
function isYarnFalse(value: unknown): boolean {
  return value === 'false' || value === '0';
}

export async function getYarnLock(filePath: string): Promise<LockFile> {
  // TODO #22198
  const yarnLockRaw = (await readLocalFile(filePath, 'utf8'))!;
  try {
    const parsed = parseSyml(yarnLockRaw);
    const lockedVersions: Record<string, string> = {};
    let lockfileVersion: number | undefined;

    for (const [key, val] of Object.entries(parsed)) {
      if (key === '__metadata') {
        // yarn 2
        lockfileVersion = parseInt(val.cacheKey, 10);
        logger.once.debug(
          `yarn.lock ${filePath} has __metadata.cacheKey=${lockfileVersion}`,
        );
      } else {
        for (const entry of key.split(', ')) {
          try {
            const { packageName, selector } = parseDescriptor(entry);

            logger.trace({ entry, version: val.version });
            lockedVersions[`${packageName}@${selector}`] = parsed[key].version;
          } catch (err) {
            logger.debug(
              { entry, err },
              'Invalid descriptor or range found in yarn.lock',
            );
          }
        }
      }
    }
    const isYarn1 = !('__metadata' in parsed);
    if (isYarn1) {
      logger.once.debug(
        `yarn.lock ${filePath} is has no __metadata so is yarn 1`,
      );
    } else {
      logger.once.debug(
        `yarn.lock ${filePath} is has __metadata so is yarn 2+`,
      );
    }
    return {
      isYarn1,
      lockfileVersion,
      lockedVersions,
    };
  } catch (err) {
    logger.debug({ filePath, err }, 'Warning: Exception parsing yarn.lock');
    return { isYarn1: true, lockedVersions: {} };
  }
}

export function getZeroInstallPaths(yarnrcYml: string): string[] {
  // TODO: fix type #22198
  let conf: any;
  try {
    conf = parseSyml(yarnrcYml);
  } catch (err) /* v8 ignore next -- TODO: add test #40625 */ {
    logger.warn({ err }, 'Error parsing .yarnrc.yml');
  }
  const paths = [
    ensureTrailingSlash(conf?.cacheFolder ?? './.yarn/cache'),
    '.pnp.cjs',
    '.pnp.js',
    '.pnp.loader.mjs',
  ];
  if (conf && isYarnFalse(conf.pnpEnableInlining)) {
    paths.push(conf.pnpDataPath ?? './.pnp.data.json');
  }
  return paths;
}

export async function isZeroInstall(yarnrcYmlPath: string): Promise<boolean> {
  const yarnrcYml = await readLocalFile(yarnrcYmlPath, 'utf8');
  // v8 ignore else -- TODO: add test #40625
  if (isString(yarnrcYml)) {
    const paths = getZeroInstallPaths(yarnrcYml);
    for (const p of paths) {
      if (await localPathExists(getSiblingFileName(yarnrcYmlPath, p))) {
        logger.debug(`Detected Yarn zero-install in ${p}`);
        return true;
      }
    }
  }
  return false;
}

export function getYarnVersionFromLock(lockfile: LockFile): string {
  const { lockfileVersion, isYarn1 } = lockfile;
  if (isYarn1) {
    return '^1.22.18';
  }
  if (lockfileVersion && lockfileVersion >= 12) {
    // This will probably be v5
    return '>=4.0.0';
  }
  if (lockfileVersion && lockfileVersion >= 10) {
    return '^4.0.0';
  }
  if (lockfileVersion && lockfileVersion >= 8) {
    // https://github.com/yarnpkg/berry/commit/9bcd27ae34aee77a567dd104947407532fa179b3
    return '^3.0.0';
  }
  if (lockfileVersion && lockfileVersion >= 6) {
    // https://github.com/yarnpkg/berry/commit/f753790380cbda5b55d028ea84b199445129f9ba
    return '^2.2.0';
  }

  return '^2.0.0';
}

export async function extractYarnCatalogs(
  catalogs: YarnCatalogs,
  packageFile: string,
  hasPackageManager: boolean,
): Promise<PackageFileContent<NpmManagerData>> {
  logger.trace(`yarn.extractYarnCatalogs(${packageFile})`);

  const yarnCatalogs = yarnCatalogsToArray(catalogs);

  const deps = extractCatalogDeps(yarnCatalogs, 'yarn');

  let yarnLock: string | undefined;
  const filePath = getSiblingFileName(packageFile, 'yarn.lock');

  if (await localPathExists(filePath)) {
    yarnLock = filePath;
  }

  return {
    deps,
    managerData: {
      yarnLock,
      hasPackageManager,
    },
  };
}

function yarnCatalogsToArray({
  catalog: defaultCatalogDeps,
  catalogs: namedCatalogs,
}: YarnCatalogs): Catalog[] {
  const result: Catalog[] = [];

  if (defaultCatalogDeps !== undefined) {
    result.push({ name: 'default', dependencies: defaultCatalogDeps });
  }

  if (!namedCatalogs) {
    return result;
  }

  for (const [name, dependencies] of Object.entries(namedCatalogs)) {
    result.push({
      name,
      dependencies,
    });
  }

  return result;
}
