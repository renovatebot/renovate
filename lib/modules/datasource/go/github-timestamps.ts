import { isUndefined } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import { GlobalConfig } from '../../../config/global.ts';
import { logger } from '../../../logger/index.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { detectPlatform } from '../../../util/common.ts';
import { queryTagsAndReleasesByName } from '../../../util/github/graphql/index.ts';
import type { GithubTagsAndReleases } from '../../../util/github/graphql/query-by-name.ts';
import type { GithubPackageConfig } from '../../../util/github/graphql/types.ts';
import type { GithubHttp } from '../../../util/http/github.ts';
import * as p from '../../../util/promises.ts';
import { regEx } from '../../../util/regex.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import {
  parseUrl,
  trimLeadingSlash,
  trimTrailingSlash,
} from '../../../util/url.ts';
import { getGoEnv } from './env.ts';
import { parseNoproxy } from './goproxy-parser.ts';
import { GithubTagTimestamp, GithubTimestampSource } from './schema.ts';

const cacheNamespace = 'datasource-go-github-timestamps';

/**
 * Versions whose timestamp is younger than this are refined with GitHub timestamps up front, and a GitHub timestamp older than this is not expected to change any more.
 */
export const githubRefinementDays = 90;

/**
 * The lifetime of the releases cache, which GitHub timestamps that may still change share.
 */
const unsettledTtlMinutes = 30;

const settledTtlMinutes = 7 * 24 * 60;

/**
 * A tag without a Release is checked again sooner, as a Release which is published for it later takes precedence over the time of the tag.
 */
const tagOnlyTtlMinutes = 24 * 60;

/**
 * As long as the default `cacheHardTtlMinutes`, for which the releases cache keeps a stale copy of the releases.
 */
const sourceTtlMinutes = 7 * 24 * 60;

interface TagRequest {
  name: string;
  /**
   * The timestamp of the version as reported by the Go proxy.
   */
  proxyTimestamp: Timestamp | null | undefined;
}

/**
 * The GitHub repository of a source URL, if it is hosted on GitHub.
 */
export function getGithubRepository(
  sourceUrl: string,
): GithubTimestampSource | null {
  if (detectPlatform(sourceUrl) !== 'github') {
    return null;
  }

  const parsedUrl = parseUrl(sourceUrl);
  /* v8 ignore next -- detectPlatform only returns a platform for parseable URLs */
  if (!parsedUrl) {
    return null;
  }

  const repository = trimTrailingSlash(
    trimLeadingSlash(parsedUrl.pathname),
  ).replace(regEx(/\.git$/), '');
  return { packageName: repository, registryUrl: parsedUrl.origin };
}

/**
 * Whether `candidate` is later than `current`, or `current` is missing.
 */
export function isLaterTimestamp(
  candidate: Timestamp,
  current: Timestamp | null | undefined,
): boolean {
  if (!current) {
    return true;
  }

  return (
    DateTime.fromISO(candidate, { zone: 'utc' }) >
    DateTime.fromISO(current, { zone: 'utc' })
  );
}

function isSettled(timestamp: Timestamp | null | undefined): boolean {
  if (!timestamp) {
    return false;
  }

  const cutoff = DateTime.now().toUTC().minus({ days: githubRefinementDays });
  return DateTime.fromISO(timestamp, { zone: 'utc' }) < cutoff;
}

function isCacheable(isPublic: boolean): boolean {
  return isPublic || GlobalConfig.get('cachePrivatePackages');
}

/**
 * The key includes `GOPROXY` and `GONOPROXY` in the same way as the releases cache key, as they decide whether a Go proxy serves the module.
 */
function getSourceCacheKey(packageName: string): string {
  return buildCacheKey(
    'source',
    packageName,
    getGoEnv().GOPROXY,
    parseNoproxy()?.toString(),
  );
}

/**
 * Records that a Go proxy served the module and that its source is the given GitHub repository, so that `getGithubSource` finds it when the releases come from a cache.
 */
export async function storeGithubSource(
  goModule: string,
  source: GithubTimestampSource,
  isPublic: boolean,
): Promise<void> {
  const key = getSourceCacheKey(goModule);
  memCache.set(buildCacheKey(cacheNamespace, key), source);
  if (!isCacheable(isPublic)) {
    return;
  }

  await packageCache.set(cacheNamespace, key, source, sourceTtlMinutes);
}

/**
 * The GitHub repository of a module which a Go proxy served, as stored by `storeGithubSource`.
 */
export async function getGithubSource(
  goModule: string,
): Promise<GithubTimestampSource | null> {
  const key = getSourceCacheKey(goModule);
  let cached = memCache.get<unknown>(buildCacheKey(cacheNamespace, key));
  if (isUndefined(cached)) {
    cached = await packageCache.get<unknown>(cacheNamespace, key);
  }

  return GithubTimestampSource.nullable()
    .catch(null)
    .parse(cached ?? null);
}

function getTagCacheKey(source: GithubPackageConfig, name: string): string {
  return buildCacheKey('tag', source.registryUrl, source.packageName, name);
}

async function getCachedTimestamp(
  source: GithubPackageConfig,
  name: string,
): Promise<Timestamp | null | undefined> {
  const cached = await packageCache.get<unknown>(
    cacheNamespace,
    getTagCacheKey(source, name),
  );
  return GithubTagTimestamp.optional().catch(undefined).parse(cached)
    ?.timestamp;
}

function getTtlMinutes(
  timestamp: Timestamp | null,
  proxyTimestamp: Timestamp | null | undefined,
  hasRelease: boolean,
): number {
  if (!isSettled(timestamp ?? proxyTimestamp)) {
    return unsettledTtlMinutes;
  }

  if (timestamp && !hasRelease) {
    return tagOnlyTtlMinutes;
  }

  return settledTtlMinutes;
}

/**
 * A timestamp which is older than `githubRefinementDays` is kept for days, and for one day if it is the time of a tag without a Release. For a name without a tag, the timestamp the Go proxy reports for the version decides.
 */
async function setCachedTimestamp(
  source: GithubPackageConfig,
  { name, proxyTimestamp }: TagRequest,
  timestamp: Timestamp | null,
  hasRelease: boolean,
): Promise<void> {
  const ttlMinutes = getTtlMinutes(timestamp, proxyTimestamp, hasRelease);
  await packageCache.set(
    cacheNamespace,
    getTagCacheKey(source, name),
    { timestamp } satisfies GithubTagTimestamp,
    ttlMinutes,
  );
}

/**
 * A Release's publication time takes precedence over the time of its tag.
 */
function getTimestampsByName(
  github: GithubTagsAndReleases,
): Map<string, Timestamp> {
  const timestamps = new Map<string, Timestamp>();
  for (const { version, releaseTimestamp } of github.tags) {
    timestamps.set(version, releaseTimestamp);
  }
  for (const { version, releaseTimestamp } of github.releases) {
    timestamps.set(version, releaseTimestamp);
  }
  return timestamps;
}

async function fetchTimestamps(
  http: GithubHttp,
  source: GithubPackageConfig,
  requests: TagRequest[],
  isPublic: boolean,
): Promise<Map<string, Timestamp | null>> {
  const result = new Map<string, Timestamp | null>();
  const missing: TagRequest[] = [];
  const cached = await p.map(requests, (request) =>
    getCachedTimestamp(source, request.name),
  );
  for (const [i, request] of requests.entries()) {
    const timestamp = cached[i];
    if (isUndefined(timestamp)) {
      missing.push(request);
    } else {
      result.set(request.name, timestamp);
    }
  }

  if (!missing.length) {
    return result;
  }

  const github = await queryTagsAndReleasesByName(
    source,
    http,
    missing.map(({ name }) => name),
  );
  const timestamps = getTimestampsByName(github);
  const failedNames = new Set(github.failedNames);
  const releaseNames = new Set(github.releases.map(({ version }) => version));
  const resolved = missing.filter(({ name }) => !failedNames.has(name));
  for (const { name } of resolved) {
    result.set(name, timestamps.get(name) ?? null);
  }

  if (isCacheable(isPublic)) {
    await p.map(resolved, (request) =>
      setCachedTimestamp(
        source,
        request,
        timestamps.get(request.name) ?? null,
        releaseNames.has(request.name),
      ),
    );
  }

  return result;
}

function getMemCacheKey(source: GithubPackageConfig, name: string): string {
  return buildCacheKey(cacheNamespace, getTagCacheKey(source, name));
}

/**
 * Looks up the GitHub timestamps of the given tag names, from the package cache where possible.
 *
 * The result has `null` for a name without a tag, and leaves out names whose lookup failed. A name which is already being looked up in this run is not looked up again.
 */
export async function getGithubTimestamps(
  http: GithubHttp,
  source: GithubPackageConfig,
  requests: TagRequest[],
  isPublic: boolean,
): Promise<Map<string, Timestamp | null>> {
  const uniqueRequests = new Map(
    requests.map((request) => [request.name, request]),
  );
  const promises = new Map<string, Promise<Timestamp | null | undefined>>();
  const unclaimed: TagRequest[] = [];
  for (const request of uniqueRequests.values()) {
    const pending = memCache.get<
      Promise<Timestamp | null | undefined> | undefined
    >(getMemCacheKey(source, request.name));
    if (pending) {
      promises.set(request.name, pending);
    } else {
      unclaimed.push(request);
    }
  }

  if (unclaimed.length) {
    const fetched = fetchTimestamps(http, source, unclaimed, isPublic).catch(
      (err) => {
        logger.debug(
          { err },
          `Go: failed to look up the GitHub tags and Releases of ${source.packageName}`,
        );
        return new Map<string, Timestamp | null>();
      },
    );
    for (const { name } of unclaimed) {
      const promise = fetched.then((timestamps) => timestamps.get(name));
      memCache.set(getMemCacheKey(source, name), promise);
      promises.set(name, promise);
    }
  }

  const result = new Map<string, Timestamp | null>();
  for (const [name, promise] of promises) {
    const timestamp = await promise;
    if (!isUndefined(timestamp)) {
      result.set(name, timestamp);
    }
  }
  return result;
}
