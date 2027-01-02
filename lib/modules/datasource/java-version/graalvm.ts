import { z } from 'zod/v4';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { type Http, HttpError } from '../../../util/http/index.ts';
import { isNotFound } from '../../../util/http/status.ts';
import { joinUrlParts } from '../../../util/url.ts';
import type { ReleaseResult } from '../types.ts';
import { MiseJavaRelease } from './schema.ts';
import type { PackageConfig } from './types.ts';

export const graalvmRegistryUrl = 'https://mise-java.jdx.dev/';

export async function getGraalvmReleases(
  http: Http,
  pkgConfig: PackageConfig,
  registryUrl: string,
): Promise<ReleaseResult | null> {
  logger.trace({ pkgConfig, registryUrl }, 'fetching GraalVM releases');

  // Build URL: /jvm/{releaseType}/{os}/{architecture}.json
  // If system detection returns null, we can't fetch - return null
  if (!pkgConfig.os || !pkgConfig.architecture) {
    logger.debug(
      { os: pkgConfig.os, architecture: pkgConfig.architecture },
      'Cannot fetch GraalVM releases without OS and architecture',
    );
    return null;
  }

  const releaseType = pkgConfig.releaseType ?? 'ga';

  const url = joinUrlParts(
    registryUrl,
    'jvm',
    releaseType,
    pkgConfig.os,
    `${pkgConfig.architecture}.json`,
  );

  const result: ReleaseResult =
    pkgConfig.vendor === 'temurin'
      ? {
          homepage: 'https://adoptium.net',
          sourceUrl: 'https://github.com/adoptium/temurin-build',
          registryUrl,
          releases: [],
        }
      : {
          homepage: 'https://www.oracle.com/java/graalvm/',
          sourceUrl: 'https://github.com/oracle/graal',
          registryUrl,
          releases: [],
        };

  try {
    const response = await http.getJson(url, z.array(MiseJavaRelease));

    // Filter by vendor and image_type. The catalog lists a version once per
    // build variant (e.g. glibc and musl), so keep each version only once.
    const versions = new Set(
      response.body
        .filter((release) => {
          return (
            release.vendor === pkgConfig.vendor &&
            release.image_type === pkgConfig.imageType
          );
        })
        .map((release) => release.version),
    );

    result.releases.push(...[...versions].map((version) => ({ version })));
  } catch (err) {
    if (err instanceof HttpError) {
      if (isNotFound(err)) {
        logger.debug({ url }, 'GraalVM releases not found (404)');
        return null;
      }
      throw new ExternalHostError(err);
    }

    throw err;
  }

  return result.releases.length ? result : null;
}
