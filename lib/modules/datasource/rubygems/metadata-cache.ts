import { logger } from '../../../logger/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { toSha256 } from '../../../util/hash.ts';
import type { Http } from '../../../util/http/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { AsyncResult } from '../../../util/result.ts';
import { Result } from '../../../util/result.ts';
import { parseUrl } from '../../../util/url.ts';
import type { ReleaseResult } from '../types.ts';
import { getV1Releases } from './common.ts';

interface CacheRecord {
  hash: string;
  data: ReleaseResult;
  isFallback?: true;
}

/**
 * The compact index lists a build for a single Ruby ABI under a content
 * address, for example `1.0.0-0123abcd`, a unique prefix of at least eight
 * characters of the build's SHA-256. The v1 API doesn't return the content
 * address, so the two lists can't match on these builds. Each of them is a
 * build of a version and platform that the lists already contain, so leave
 * them out of the comparison.
 */
const contentAddressedVersion = regEx(/^[^-]+-[0-9a-f]{8,64}$/);

function hashVersions(versions: string[]): string {
  const comparable = versions.filter(
    (version) => !contentAddressedVersion.test(version),
  );
  return toSha256([...new Set(comparable)].sort().join(','));
}

function hashReleases(releases: ReleaseResult): string {
  const versions = releases.releases.map((release) => {
    const platform = release.constraints?.platform?.[0];

    if (platform && platform !== 'ruby') {
      return `${release.version}-${platform}`;
    }

    return release.version;
  });

  return hashVersions(versions);
}

interface CacheNotFoundError {
  type: 'cache-not-found';
}
interface CacheStaleError {
  type: 'cache-stale';
  cache: CacheRecord;
}
interface CacheInvalidError {
  type: 'cache-invalid';
}
type CacheLoadError = CacheNotFoundError | CacheStaleError;
type CacheError = CacheNotFoundError | CacheStaleError | CacheInvalidError;

export class MetadataCache {
  private readonly http: Http;

  constructor(http: Http) {
    this.http = http;
  }

  async getRelease(
    registryUrl: string,
    packageName: string,
    versions: string[],
  ): Promise<ReleaseResult> {
    const cacheNs = `datasource-rubygems`;
    const cacheKey = buildCacheKey('metadata-cache', registryUrl, packageName);
    const versionsHash = hashVersions(versions);

    function loadCache(): AsyncResult<ReleaseResult, CacheLoadError> {
      return Result.wrapNullable<CacheRecord, CacheLoadError, CacheLoadError>(
        packageCache.get<CacheRecord>(cacheNs, cacheKey),
        { type: 'cache-not-found' },
      ).transform((cache) => {
        return versionsHash === cache.hash
          ? Result.ok(cache.data)
          : Result.err({ type: 'cache-stale', cache });
      });
    }

    async function saveCache(
      cache: CacheRecord,
      ttlMinutes = 100 * 24 * 60,
      ttlDelta = 10 * 24 * 60,
    ): Promise<void> {
      const registryHostname = parseUrl(registryUrl)?.hostname;
      // v8 ignore else -- needs a save against a non-rubygems.org host
      if (registryHostname === 'rubygems.org') {
        const ttlRandomDelta = Math.floor(Math.random() * ttlDelta);
        const ttl = ttlMinutes + ttlRandomDelta;
        await packageCache.set(cacheNs, cacheKey, cache, ttl);
      }
    }

    return await loadCache()
      .catch((err) =>
        getV1Releases(this.http, registryUrl, packageName).transform(
          async (
            data: ReleaseResult,
          ): Promise<Result<ReleaseResult, CacheError>> => {
            const dataHash = hashReleases(data);
            if (dataHash === versionsHash) {
              await saveCache({
                hash: dataHash,
                data,
              });
              return Result.ok(data);
            }

            /**
             * Return stale cache for 24 hours,
             * if metadata is inconsistent with versions list.
             */
            if (err.type === 'cache-stale') {
              const staleCache = err.cache;
              // v8 ignore else -- needs a stale cache already marked fallback
              if (!staleCache.isFallback) {
                await saveCache(
                  { ...staleCache, isFallback: true },
                  24 * 60,
                  0,
                );
              }
              return Result.ok(staleCache.data);
            }

            return Result.err({ type: 'cache-invalid' });
          },
        ),
      )
      .catch((err) => {
        logger.debug(
          { err },
          'Rubygems: error fetching rubygems data, falling back to versions-only result',
        );
        const releases = versions.map((version) => ({ version }));
        return Result.ok({ releases });
      })
      .unwrapOrThrow();
  }
}
