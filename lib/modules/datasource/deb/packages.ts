import { isNonEmptyString } from '@sindresorhus/is';
import upath from 'upath';
import { logger } from '../../../logger/index.ts';
import * as fs from '../../../util/fs/index.ts';
import { toSha256 } from '../../../util/hash.ts';
import type { Http } from '../../../util/http/index.ts';
import { regEx } from '../../../util/regex.ts';
import { joinUrlParts } from '../../../util/url.ts';
import { computeFileChecksum } from './checksum.ts';
import { cacheSubDir } from './common.ts';
import { getReleaseFileContent } from './release.ts';
import { type DownloadedPackage, PackagesCompressionAlgos } from './types.ts';
import { checkIfModified, getBaseSuiteUrl, getPackagePath } from './url.ts';
import { extract, getFileCreationTime } from './utils.ts';

/**
 * Downloads and extracts a package file from a component URL.
 *
 * @param componentUrl - The URL of the component.
 * @param http - The HTTP client to use for downloading.
 * @returns The path to the extracted file and the last modification timestamp.
 * @throws Will throw an error if no valid compression method is found.
 */
export async function downloadAndExtractPackage(
  componentUrl: string,
  http: Http,
): Promise<DownloadedPackage> {
  const packageUrlHash = toSha256(componentUrl);
  const fullCacheDir = await fs.ensureCacheDir(cacheSubDir);
  const extractedFile = upath.join(fullCacheDir, `${packageUrlHash}.txt`);
  let lastTimestamp = await getFileCreationTime(extractedFile);
  const releaseFile = upath.join(fullCacheDir, `${packageUrlHash}.release`);
  const baseSuiteUrl = getBaseSuiteUrl(componentUrl);
  const packagePath = getPackagePath(componentUrl);

  // fetch release file content to check which package file to download including its compression method
  let releaseContent: string | null;
  try {
    releaseContent = await getReleaseFileContent(
      baseSuiteUrl,
      releaseFile,
      http,
    );
  } catch (err) {
    releaseContent = null;
    logger.debug({ baseSuiteUrl, err }, 'Failed to fetch release file content');
  }

  let packageReleaseInfo;
  if (releaseContent) {
    // packageReleaseInfo is set, there is a release file,
    // so we can check which package file to download and retrieve its hash value
    // NOTE: this could also be an uncompressed package file
    try {
      packageReleaseInfo = getPackageFromReleaseFile(
        releaseContent,
        packagePath,
      );
    } catch (err) {
      logger.debug(
        { baseSuiteUrl, packagePath, err },
        'Failed to parse package info from release file',
      );
    }
  }

  if (!packageReleaseInfo) {
    // if packageReleaseInfo is null, it means either no release file could be fetched,
    // or the package file information could not be found in the release file,
    // so we fall back to the original behavior of this data module and try to download
    // the Package.gz file without a hash value
    packageReleaseInfo = {
      hash: '',
      compression: 'gz',
      packagesFile: packagePath,
    };

    logger.debug(
      { baseSuiteUrl, packagePath },
      'Default to retrieving Package.gz file',
    );
  }

  const hasCompression = isNonEmptyString(packageReleaseInfo.compression);

  let downloadedPackageFile: string;
  let packageDownloadUrl: string;

  if (hasCompression) {
    downloadedPackageFile = upath.join(
      fullCacheDir,
      `${packageUrlHash}.${packageReleaseInfo.compression}`,
    );
    packageDownloadUrl = joinUrlParts(
      componentUrl,
      `Packages.${packageReleaseInfo.compression}`,
    );
  } else {
    downloadedPackageFile = extractedFile;
    packageDownloadUrl = joinUrlParts(componentUrl, 'Packages');
  }

  const packageFileChanged = await downloadPackageFile(
    packageDownloadUrl,
    downloadedPackageFile,
    packageReleaseInfo.hash,
    http,
  );

  // lastTimestamp undefined if extracted file does not exist
  if (packageFileChanged || !lastTimestamp) {
    if (hasCompression) {
      // let's extract if we have a compressed file
      try {
        await extract(
          downloadedPackageFile,
          packageReleaseInfo.compression,
          extractedFile,
        );
      } catch (error) {
        logger.warn(
          {
            downloadedPackageFile,
            componentUrl,
            compression: packageReleaseInfo.compression,
            err: error,
          },
          'Failed to extract package file from compressed file',
        );
        // remove the partly extracted file, otherwise it would be used on the
        // next lookup because the compressed file still matches its hash
        await fs.rmCache(extractedFile);
        throw error;
      }
    }

    lastTimestamp = await getFileCreationTime(extractedFile);

    if (!lastTimestamp) {
      // extracting or downloading uncompressed Packages file went wrong
      throw new Error('Missing metadata in extracted package index file!');
    }
  }

  return { extractedFile, lastTimestamp };
}

/**
 * Retrieves the packages file (e.g. Packages.gz) from the release file.
 * It returns the packages file in the following order (Packages.xz, Packages.gz) if available.
 *
 * @param releaseFileContent - The content of the InRelease or Release file.
 * @param basePackageUrl - The base URL of the package.
 * @throws Will throw an error if no packages file is found for the basePackageUrl in the release file.
 * @returns The hash and the packages file URL (without baseUrl).
 */
export function getPackageFromReleaseFile(
  releaseFileContent: string,
  basePackageUrl: string,
): {
  hash: string;
  compression: string;
  packagesFile: string;
} {
  const compressionMethods = [...PackagesCompressionAlgos, ''];

  for (const compressionMethod of compressionMethods) {
    let packagesFile = '';
    if (isNonEmptyString(compressionMethod)) {
      packagesFile = joinUrlParts(
        basePackageUrl,
        `Packages.${compressionMethod}`,
      );
    } else {
      packagesFile = joinUrlParts(basePackageUrl, 'Packages');
    }
    // 64 --> SHA256
    // the path must end the line, which may also be the last line of the file
    const regex = regEx(
      `\\s+(?<hash>[a-f0-9]{64})\\s+\\d+\\s+${RegExp.escape(packagesFile)}(?:\\r?\\n|$)`,
    );

    const match = regex.exec(releaseFileContent);
    if (match) {
      return {
        hash: match.groups!.hash,
        compression: compressionMethod,
        packagesFile,
      };
    }
  }

  throw new Error(`No valid package file found in release files`);
}

/**
 * Downloads a package file if its checksum does not match the expected hash
 * or the already downloaded file is outdated.
 *
 * @param packageUrl - The URL of the package file to download.
 * @param packageFile - The path where the Package file will be saved.
 * @param packageHash - The expected SHA256 hash of the package file.
 * @param http - The HTTP client to use for downloading.
 * @returns True if the file was downloaded or changed, otherwise false.
 */
export async function downloadPackageFile(
  packageUrl: string,
  packageFile: string,
  packageHash: string,
  http: Http,
): Promise<boolean> {
  const lastDownloadTime = await getFileCreationTime(packageFile);
  const hashProvided = isNonEmptyString(packageHash);

  if (lastDownloadTime && hashProvided) {
    // check whether the file is modified locally
    const fileChecksum = await computeFileChecksum(packageFile);
    if (fileChecksum === packageHash) {
      logger.debug(
        { url: packageUrl, targetFile: packageFile },
        'Package file is already downloaded and checksums match',
      );
      return false;
    }
  } else if (lastDownloadTime) {
    // package file exists but we cannot validate it with a hash value,
    // so we check if the file is outdated by comparing the last modified date of the file with the Last-Modified header of the package file URL
    let needsDownload = true;

    // release file has been downloaded before, check if it is modified
    try {
      needsDownload = await checkIfModified(packageUrl, lastDownloadTime, http);
    } catch (err) {
      logger.debug(
        { url: packageUrl, err },
        'Could not check if package file is modified, continue with download',
      );
    }

    if (!needsDownload) {
      logger.debug(
        { url: packageUrl, targetFile: packageFile },
        'Package file is already downloaded and not modified since last download',
      );
      return false;
    }
  }

  // download the package file as it does not exist or the hash value does not match
  logger.debug(
    { url: packageUrl, targetFile: packageFile },
    'Downloading Debian package file',
  );
  const readStream = http.stream(packageUrl);
  const writeStream = fs.createCacheWriteStream(packageFile);
  try {
    await fs.pipeline(readStream, writeStream);
  } catch (err) {
    // remove the partly downloaded file, otherwise it could be used on the next lookup
    await fs.rmCache(packageFile);
    throw err;
  }

  // if we got a hash value, we have to compare the checksums
  // the checksum should be retrieved from InRelease or Release file but
  // may not be available in every case
  if (isNonEmptyString(packageHash)) {
    const actualChecksum = await computeFileChecksum(packageFile);

    if (actualChecksum !== packageHash) {
      await fs.rmCache(packageFile);
      throw new Error('SHA256 checksum validation failed');
    }
  }

  return true;
}
