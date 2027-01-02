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
import { addV1Metadata, getV1VersionEntries } from './common.ts';
import type { GemVersionEntry } from './schema.ts';
import { toReleaseResult } from './schema.ts';

interface CacheRecord {
  hash: string;
  data: ReleaseResult;
  isFallback?: true;
}

/**
 * rubygems.org gives a build for a single Ruby ABI a content address: the
 * shortest unique prefix of its SHA-256, at least eight characters long.
 * The compact index lists the build as `<version>-<content address>`.
 * The v1 API returns the full SHA-256 instead, so compare the first eight
 * characters on both sides.
 */
const contentAddressedVersion = regEx(
  /^(?<token>[^-]+-[0-9a-f]{8})[0-9a-f]{0,56}$/,
);

function hashVersions(versions: string[]): string {
  const tokens = versions.map((version) =>
    version.replace(contentAddressedVersion, '$<token>'),
  );
  return toSha256(tokens.sort().join(','));
}

function hashVersionEntries(entries: GemVersionEntry[]): string {
  const tokens = entries.map(({ number, platform, ruby_abi, sha }) => {
    if (ruby_abi && sha) {
      return `${number}-${sha.slice(0, 8)}`;
    }

    if (platform && platform !== 'ruby') {
      return `${number}-${platform}`;
    }

    return number;
  });

  return toSha256(tokens.sort().join(','));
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
        getV1VersionEntries(this.http, registryUrl, packageName).transform(
          async (
            entries: GemVersionEntry[],
          ): Promise<Result<ReleaseResult, CacheError>> => {
            const data = await addV1Metadata(
              this.http,
              registryUrl,
              packageName,
              toReleaseResult(entries),
            );
            const dataHash = hashVersionEntries(entries);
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
