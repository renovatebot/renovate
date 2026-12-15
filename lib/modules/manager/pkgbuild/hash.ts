import upath from 'upath';
import { logger } from '../../../logger/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import * as fs from '../../../util/fs/index.ts';
import { ensureCacheDir } from '../../../util/fs/index.ts';
import { hashStream, toSha256 } from '../../../util/hash.ts';
import { Http } from '../../../util/http/index.ts';
import type { Checksums } from './types.ts';

const http = new Http('pkgbuild');

const hashCacheTTL = 10080; // in minutes == 1 week

/**
 * Download file and compute checksums (internal implementation)
 * Downloads the file once to cache, then computes all hashes via streams
 */
async function _computeChecksums(url: string): Promise<Checksums> {
  // Get cache directory for temporary file storage
  const cacheDir = await ensureCacheDir('pkgbuild');
  // unique per URL, so concurrent downloads of equally named files don't collide
  const downloadPath = upath.join(cacheDir, toSha256(url));

  logger.debug(
    { url, downloadPath },
    'Downloading file for checksum computation',
  );

  // Download file once to cache
  const readStream = http.stream(url);
  const writeStream = fs.createCacheWriteStream(downloadPath);

  try {
    await fs.pipeline(readStream, writeStream);

    // Compute all hashes from cached file via streams (avoids loading into memory)
    const [sha256, sha512, b2, md5] = await Promise.all([
      hashStream(fs.createCacheReadStream(downloadPath), 'sha256'),
      hashStream(fs.createCacheReadStream(downloadPath), 'sha512'),
      hashStream(fs.createCacheReadStream(downloadPath), 'blake2b512'),
      hashStream(fs.createCacheReadStream(downloadPath), 'md5'),
    ]);

    const checksums: Checksums = { sha256, sha512, b2, md5 };
    logger.debug({ checksums }, 'Computed checksums for new version');
    return checksums;
  } finally {
    await fs.rmCache(downloadPath);
  }
}

/**
 * Download file and compute checksums with caching
 * Results are cached by URL to avoid repeated downloads
 */
export function computeChecksums(url: string): Promise<Checksums> {
  return withCache(
    {
      namespace: 'pkgbuild-hash',
      key: buildCacheKey('computeChecksums', url),
      ttlMinutes: hashCacheTTL,
      // source URLs may point at private hosts; never share across repos
      public: false,
    },
    () => _computeChecksums(url),
  );
}
