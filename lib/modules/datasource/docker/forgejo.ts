import { isNonEmptyObject, isNonEmptyString } from '@sindresorhus/is';
import { z } from 'zod/v4';
import { GlobalConfig } from '../../../config/global.ts';
import { logger } from '../../../logger/index.ts';
import type { CombinedHostRule } from '../../../types/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { Http } from '../../../util/http/index.ts';
import type { HttpOptions } from '../../../util/http/types.ts';
import { coerceObject } from '../../../util/object.ts';
import { LooseArray } from '../../../util/schema-utils/index.ts';
import { MaybeTimestamp, type Timestamp } from '../../../util/timestamp.ts';
import { joinUrlParts, parseLinkHeader, parseUrl } from '../../../util/url.ts';
import { dockerDatasourceId } from './common.ts';
import type { RegistryTimestampsConfig } from './types.ts';

/** Forgejo and Gitea default to at most 50 items per page */
const pageSize = 50;

/** Upper bound on pages fetched per image, newest versions first, so only the oldest tags miss a timestamp */
const maxPages = 50;

const cacheNamespace = 'datasource-docker-package-timestamps';

/** The newest versions are fetched on every lookup, so known timestamps can be kept for long */
const cacheTtlMinutes = 90 * 24 * 60;

const PackageVersions = LooseArray(
  z.object({
    name: z.string(),
    version: z.string(),
    created_at: MaybeTimestamp,
  }),
);

type ForgejoHostType = 'forgejo' | 'gitea';

function getApiUrl(registryHost: string, registryApiUrl?: string): string {
  return registryApiUrl ?? joinUrlParts(registryHost, 'api/v1');
}

/**
 * Splits `<owner>/<name...>` into the package owner and the package name, which may contain `/`.
 * Forgejo and Gitea store both in lower case.
 */
function getPackage(
  dockerRepository: string,
): { owner: string; name: string } | null {
  const [owner, ...rest] = dockerRepository.toLowerCase().split('/');
  if (!rest.length) {
    return null;
  }
  return { owner, name: rest.join('/') };
}

function hasCredentials(rule: CombinedHostRule): boolean {
  return (
    isNonEmptyString(rule.token) ||
    isNonEmptyString(rule.username) ||
    isNonEmptyString(rule.password)
  );
}

/**
 * Returns credentials for the API from the registry's `docker` host rule, unless a host rule for the API already has some.
 * Only used when the API is served from the registry host, so registry credentials never go to another host.
 * A Forgejo or Gitea access token works for both the registry and the API.
 */
function getAuthOptions(
  hostType: ForgejoHostType,
  apiUrl: string,
  registryHost: string,
): HttpOptions {
  if (hasCredentials(hostRules.find({ hostType, url: apiUrl }))) {
    return {};
  }

  if (parseUrl(apiUrl)?.host !== parseUrl(registryHost)?.host) {
    return {};
  }

  const { username, password, token } = hostRules.find({
    hostType: dockerDatasourceId,
    url: registryHost,
  });
  if (isNonEmptyString(password)) {
    return { username, password };
  }
  if (isNonEmptyString(token)) {
    return { token };
  }
  return {};
}

/**
 * Fetches pages of package versions, newest first, and returns the push time of each tag.
 * Stops after the first page with an already known push time, as everything older is known too.
 * Manifest digests are listed as versions too, and are skipped.
 * The next page is requested while the `Link` header has a `next` link, but its URL is built from `pageUrl`, so a server can't send the request to another host.
 */
async function getTimestamps(
  http: Http,
  pageUrl: (page: number) => string,
  packageName: string,
  httpOptions: HttpOptions,
  knownTimestamps: Map<string, Timestamp>,
): Promise<Map<string, Timestamp>> {
  const timestamps = new Map<string, Timestamp>();
  let isKnown = false;
  for (let page = 1; page <= maxPages; page++) {
    const { body, headers } = await http.getJson(
      pageUrl(page),
      httpOptions,
      PackageVersions,
    );
    for (const { name, version, created_at } of body) {
      if (
        name === packageName &&
        created_at &&
        !version.startsWith('sha256:') &&
        !timestamps.has(version)
      ) {
        timestamps.set(version, created_at);
        isKnown ||= knownTimestamps.get(version) === created_at;
      }
    }
    if (isKnown || !parseLinkHeader(headers.link)?.next) {
      break;
    }
  }
  return new Map([...knownTimestamps, ...timestamps]);
}

/**
 * Lists versions with the owner's package search, which works on all Forgejo and Gitea versions.
 * `q` is a substring match, so entries of other packages are filtered out by name.
 */
function searchVersions(
  http: Http,
  apiUrl: string,
  owner: string,
  name: string,
  httpOptions: HttpOptions,
  knownTimestamps: Map<string, Timestamp>,
): Promise<Map<string, Timestamp>> {
  const url = joinUrlParts(apiUrl, 'packages', encodeURIComponent(owner));
  const query = `type=container&q=${encodeURIComponent(name)}&limit=${pageSize}`;
  return getTimestamps(
    http,
    (page) => `${url}?${query}&page=${page}`,
    name,
    httpOptions,
    knownTimestamps,
  );
}

async function fetchTimestamps(
  hostType: ForgejoHostType,
  apiUrl: string,
  owner: string,
  name: string,
  httpOptions: HttpOptions,
  knownTimestamps: Map<string, Timestamp>,
): Promise<Map<string, Timestamp>> {
  const http = new Http(hostType);
  if (hostType === 'gitea') {
    // Gitea 1.24+ lists the versions of one package
    const url = joinUrlParts(
      apiUrl,
      'packages',
      encodeURIComponent(owner),
      'container',
      encodeURIComponent(name),
    );
    try {
      return await getTimestamps(
        http,
        (page) => `${url}?limit=${pageSize}&page=${page}`,
        name,
        httpOptions,
        knownTimestamps,
      );
    } catch (err) {
      logger.trace(
        { err },
        `Docker: Gitea could not list versions of ${owner}/${name}, searching packages instead`,
      );
    }
  }

  return searchVersions(
    http,
    apiUrl,
    owner,
    name,
    httpOptions,
    knownTimestamps,
  );
}

/**
 * Returns the push time of each tag, and caches them when the API is read without credentials or `cachePrivatePackages` is enabled.
 */
async function getTagTimestamps(
  hostType: ForgejoHostType,
  { registryHost, dockerRepository, registryApiUrl }: RegistryTimestampsConfig,
): Promise<Map<string, Timestamp> | null> {
  const pkg = getPackage(dockerRepository);
  if (!pkg) {
    logger.debug(
      `Docker: ${dockerRepository} is not an <owner>/<name> image, so it has no ${hostType} package`,
    );
    return null;
  }

  const { owner, name } = pkg;
  const apiUrl = getApiUrl(registryHost, registryApiUrl);
  const httpOptions = getAuthOptions(hostType, apiUrl, registryHost);

  const isPrivate =
    isNonEmptyObject(httpOptions) ||
    hasCredentials(hostRules.find({ hostType, url: apiUrl }));
  if (isPrivate && !GlobalConfig.get('cachePrivatePackages')) {
    return fetchTimestamps(
      hostType,
      apiUrl,
      owner,
      name,
      httpOptions,
      new Map(),
    );
  }

  const cacheKey = buildCacheKey(hostType, apiUrl, owner, name);
  const cached = await packageCache.get<Record<string, Timestamp>>(
    cacheNamespace,
    cacheKey,
  );
  const timestamps = await fetchTimestamps(
    hostType,
    apiUrl,
    owner,
    name,
    httpOptions,
    new Map(Object.entries(coerceObject(cached))),
  );
  await packageCache.set(
    cacheNamespace,
    cacheKey,
    Object.fromEntries(timestamps),
    cacheTtlMinutes,
  );
  return timestamps;
}

/**
 * Returns the time each tag was last pushed, as recorded by the Forgejo package registry.
 * Re-pushing a tag replaces its package version, so `created_at` is the time of the last push.
 */
export function getForgejoTagTimestamps(
  config: RegistryTimestampsConfig,
): Promise<Map<string, Timestamp> | null> {
  return getTagTimestamps('forgejo', config);
}

/**
 * Returns the time each tag was last pushed, as recorded by the Gitea package registry.
 * Re-pushing a tag replaces its package version, so `created_at` is the time of the last push.
 */
export function getGiteaTagTimestamps(
  config: RegistryTimestampsConfig,
): Promise<Map<string, Timestamp> | null> {
  return getTagTimestamps('gitea', config);
}
