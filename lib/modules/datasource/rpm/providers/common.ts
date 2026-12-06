import { randomUUID } from 'node:crypto';
import { isNullOrUndefined } from '@sindresorhus/is';
import upath from 'upath';
import { logger } from '../../../../logger/index.ts';
import { createDecompressStream } from '../../../../util/compress.ts';
import * as fs from '../../../../util/fs/index.ts';
import { hashStream, toSha256 } from '../../../../util/hash.ts';
import type { Http, HttpOptions } from '../../../../util/http/index.ts';
import { isNotModified } from '../../../../util/http/status.ts';
import { acquireLock } from '../../../../util/mutex.ts';
import type { ReleaseResult } from '../../types.ts';
import { datasource } from '../common.ts';

const cacheSubDir = datasource;

type RpmVersionValue = boolean | number | string | null | undefined;

export function formatRpmVersion(
  ver: RpmVersionValue,
  rel?: RpmVersionValue,
): string | null {
  if (isNullOrUndefined(ver)) {
    return null;
  }

  const version = String(ver);

  if (isNullOrUndefined(rel)) {
    return version;
  }

  return `${version}-${String(rel)}`;
}

export function buildReleaseResult(
  versions: Iterable<string>,
): ReleaseResult | null {
  const uniqueVersions = [...new Set(versions)];

  if (uniqueVersions.length === 0) {
    return null;
  }

  return {
    releases: uniqueVersions.map((version) => ({ version })),
  };
}

async function getFileCreationTime(
  filePath: string,
): Promise<Date | undefined> {
  const stats = await fs.statCacheFile(filePath);
  return stats?.ctime;
}

async function checkIfModified(
  url: string,
  lastDownloadTimestamp: Date,
  http: Http,
): Promise<boolean> {
  const options: HttpOptions = {
    headers: {
      'If-Modified-Since': lastDownloadTimestamp.toUTCString(),
    },
  };

  try {
    const response = await http.head(url, options);
    return !isNotModified(response);
  } catch (err) {
    logger.warn(
      {
        err,
        lastDownloadTimestamp,
        url,
      },
      'Could not determine if metadata file is modified since last download',
    );
    return true;
  }
}

async function downloadFileToCache(
  url: string,
  cachePath: string,
  http: Http,
  lastDownloadTimestamp?: Date,
): Promise<boolean> {
  let needsToDownload = true;

  if (lastDownloadTimestamp) {
    needsToDownload = await checkIfModified(url, lastDownloadTimestamp, http);
  }

  if (!needsToDownload) {
    logger.debug(`No need to download ${url}, file is up to date.`);
    return false;
  }

  const readStream = http.stream(url);
  const writeStream = fs.createCacheWriteStream(cachePath);
  await fs.pipeline(readStream, writeStream);

  const compressedStats = await fs.statCacheFile(cachePath);
  if (!compressedStats || compressedStats.size === 0) {
    logger.debug(`Empty response body from getting ${url}.`);
    throw new Error(`Empty response body from getting ${url}.`);
  }

  return true;
}

async function decompressFile(
  compressedFile: string,
  decompressedFile: string,
): Promise<void> {
  const readStream = fs.createCacheReadStream(compressedFile);
  const decompressStream = await createDecompressStream(readStream);

  if (decompressStream === readStream) {
    // The file is not compressed: rename it into place instead of copying it
    readStream.destroy();
    await fs.renameCacheFile(compressedFile, decompressedFile);
    return;
  }

  const tempFile = `${decompressedFile}.${randomUUID()}.tmp`;

  try {
    await fs.pipeline(decompressStream, fs.createCacheWriteStream(tempFile));
    // Only replace the shared cache file after a successful decompress.
    await fs.renameCacheFile(tempFile, decompressedFile);
  } finally {
    await fs.rmCache(tempFile);
  }
}

export async function getCachedDecompressedFile(
  http: Http,
  url: string,
  extension: 'xml',
  sha256?: string,
): Promise<string> {
  const releaseLock = await acquireLock(
    `decompressed-file:${url}:${extension}`,
    'datasource-rpm',
  );

  try {
    const cacheDir = await fs.ensureCacheDir(cacheSubDir);
    const urlHash = toSha256(url);
    // Older cache files have not been checked against the manifest.
    const filename = sha256
      ? `${urlHash}.verified.${extension}`
      : `${urlHash}.${extension}`;
    const decompressedFile = upath.join(cacheDir, filename);
    let lastTimestamp = await getFileCreationTime(decompressedFile);
    if (sha256 && lastTimestamp) {
      return decompressedFile;
    }

    const compressedFile = upath.join(
      cacheDir,
      `${randomUUID()}_${urlHash}.gz`,
    );

    try {
      const wasUpdated = await downloadFileToCache(
        url,
        compressedFile,
        http,
        lastTimestamp,
      );

      if (sha256) {
        const actual = await hashStream(
          fs.createCacheReadStream(compressedFile),
          'sha256',
        );
        if (actual !== sha256) {
          throw new Error(`SHA-256 checksum mismatch for ${url}`);
        }
      }

      if (wasUpdated || !lastTimestamp) {
        try {
          await decompressFile(compressedFile, decompressedFile);
          lastTimestamp = await getFileCreationTime(decompressedFile);
        } catch (err) {
          logger.warn(
            {
              compressedFile,
              err,
              extension,
              decompressedFile,
              url,
            },
            'Failed to extract RPM metadata file from compressed file',
          );
        }
      }

      if (!lastTimestamp) {
        throw new Error('Missing metadata in extracted RPM metadata file!');
      }

      return decompressedFile;
    } finally {
      if (await fs.cachePathExists(compressedFile)) {
        await fs.rmCache(compressedFile);
      }
    }
  } finally {
    releaseLock();
  }
}
