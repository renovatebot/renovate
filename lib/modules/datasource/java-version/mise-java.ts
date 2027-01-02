import { z } from 'zod/v4';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { type Http, HttpError } from '../../../util/http/index.ts';
import { isNotFound } from '../../../util/http/status.ts';
import { joinUrlParts } from '../../../util/url.ts';
import type { ReleaseResult } from '../types.ts';
import { MiseJavaRelease } from './schema.ts';
import type { MiseJavaVendor, PackageConfig } from './types.ts';

export const miseJavaRegistryUrl = 'https://mise-java.jdx.dev/';

interface MiseJavaVendorInfo {
  homepage: string;
  sourceUrl: string;
  /** Whether `created_at` is the upstream release time, rather than the time mise-java recorded the archive */
  hasReleaseTimestamps: boolean;
}

const vendorInfo: Record<MiseJavaVendor, MiseJavaVendorInfo> = {
  'oracle-graalvm': {
    homepage: 'https://www.oracle.com/java/graalvm/',
    sourceUrl: 'https://github.com/oracle/graal',
    hasReleaseTimestamps: false,
  },
  temurin: {
    homepage: 'https://adoptium.net/',
    sourceUrl: 'https://github.com/adoptium/temurin-build',
    hasReleaseTimestamps: true,
  },
};

/**
 * Returns the releases of a vendor from the catalog mise resolves Java versions from,
 * so the versions are the names mise installs (e.g. Temurin's out-of-band `21.0.13.1+2.0.LTS`).
 */
export async function getMiseJavaReleases(
  http: Http,
  pkgConfig: PackageConfig & { vendor: MiseJavaVendor },
  registryUrl: string,
): Promise<ReleaseResult | null> {
  logger.trace({ pkgConfig, registryUrl }, 'fetching mise-java releases');

  // Build URL: /jvm/{releaseType}/{os}/{architecture}.json
  // If system detection returns null, we can't fetch - return null
  if (!pkgConfig.os || !pkgConfig.architecture) {
    logger.debug(
      { os: pkgConfig.os, architecture: pkgConfig.architecture },
      'Cannot fetch mise-java releases without OS and architecture',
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

  const { homepage, sourceUrl, hasReleaseTimestamps } =
    vendorInfo[pkgConfig.vendor];
  const result: ReleaseResult = {
    homepage,
    sourceUrl,
    registryUrl,
    releases: [],
  };

  try {
    const response = await http.getJson(url, z.array(MiseJavaRelease));

    for (const release of response.body) {
      // mise puts features such as musl into the version name (`temurin-musl-21.0.13+9.0.LTS`),
      // so these archives are not installed as `<vendor>-<version>`
      if (
        release.vendor !== pkgConfig.vendor ||
        release.image_type !== pkgConfig.imageType ||
        release.features?.length
      ) {
        continue;
      }
      const releaseTimestamp = hasReleaseTimestamps ? release.created_at : null;
      result.releases.push({
        version: release.version,
        ...(releaseTimestamp && { releaseTimestamp }),
      });
    }
  } catch (err) {
    if (err instanceof HttpError) {
      if (isNotFound(err)) {
        logger.debug({ url }, 'mise-java releases not found (404)');
        return null;
      }
      throw new ExternalHostError(err);
    }

    throw err;
  }

  return result.releases.length ? result : null;
}
