import { copyFile } from 'node:fs/promises';
import { codeBlock } from 'common-tags';
import type { DirectoryResult } from 'tmp-promise';
import { dir } from 'tmp-promise';
import upath from 'upath';
import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { toSha256 } from '../../../util/hash.ts';
import { Http } from '../../../util/http/index.ts';
import { joinUrlParts } from '../../../util/url.ts';
import { cacheSubDir } from './common.ts';
import {
  computeFileChecksum,
  getComponentUrl,
  getPackageUrl,
  mockFetchInReleaseContent,
} from './index.spec.ts';
import {
  downloadAndExtractPackage,
  downloadPackageFile,
  getPackageFromReleaseFile,
} from './packages.ts';
import { getBaseSuiteUrl } from './url.ts';
import * as fileUtils from './utils.ts';

const debBaseUrl = 'http://deb.debian.org';

describe('modules/datasource/deb/packages', () => {
  let downloadedPackageFile: string;

  const fixturePackagesArchiveXzPath = Fixtures.getPath('Packages.xz');

  const packageArgs: [release: string, component: string, arch: string] = [
    'stable',
    'non-free',
    'amd64',
  ];

  describe('getPackageFromReleaseFile', () => {
    const fixtureInReleaseBookworm = Fixtures.get('InReleaseBookworm');

    it('retrieves Packages.xz file from the release file', () => {
      const packageBaseUrl = 'main/binary-arm64/';
      const fixtureInRelease = Fixtures.get('InRelease');

      const { hash, packagesFile } = getPackageFromReleaseFile(
        fixtureInRelease,
        packageBaseUrl,
      );

      expect(hash).toEqual(
        '14fd8848875e988f92d00d0baeb058c068b8352d537d2836eb1f0a6633c7cdd2',
      );

      expect(packagesFile).toEqual(`${packageBaseUrl}Packages.xz`);
    });

    it('retrieve Packages.xz if there is only Packages.xz available', () => {
      const { hash, packagesFile } = getPackageFromReleaseFile(
        fixtureInReleaseBookworm,
        'main/binary-arm64/',
      );

      expect(hash).toEqual(
        'e6334c735d1e2485ec9391c822fb133f18d18c27dc880a2678017f0365142543',
      );

      expect(packagesFile).toEqual('main/binary-arm64/Packages.xz');
    });

    it('retrieve Packages file if no compression is available', () => {
      const { hash, packagesFile } = getPackageFromReleaseFile(
        fixtureInReleaseBookworm,
        'main/binary-mipsel/',
      );

      expect(hash).toEqual(
        'ffd78fe14e1cc1883029fce4d128d2f8eb81bf338a64e2318251e908a714c987',
      );

      expect(packagesFile).toEqual('main/binary-mipsel/Packages');
    });

    it('throw error if no packages file was found', () => {
      expect(() => {
        getPackageFromReleaseFile(
          fixtureInReleaseBookworm,
          'main/non-existend/',
        );
      }).toThrow('No valid package file found in release files');
    });

    it('matches the last entry of a release file without trailing newline', () => {
      const releaseContent =
        'SHA256:\n' +
        ' 0adc3569f322f7c993a39f471783aba9f91792789e57774ed2a28b3ecbbe0e0c    54196 main/binary-amd64/Packages.xz';

      expect(
        getPackageFromReleaseFile(releaseContent, 'main/binary-amd64/'),
      ).toEqual({
        hash: '0adc3569f322f7c993a39f471783aba9f91792789e57774ed2a28b3ecbbe0e0c',
        compression: 'xz',
        packagesFile: 'main/binary-amd64/Packages.xz',
      });
    });

    it('does not match a longer path on the last line', () => {
      const releaseContent =
        'SHA256:\n' +
        ' 0adc3569f322f7c993a39f471783aba9f91792789e57774ed2a28b3ecbbe0e0c    54196 main/binary-amd64/Packages.xz.old';

      expect(() =>
        getPackageFromReleaseFile(releaseContent, 'main/binary-amd64/'),
      ).toThrow('No valid package file found in release files');
    });

    it('do not match invalid release file lines', () => {
      // multiple paths in one line must not match
      const invalidInRelease = codeBlock`
        SHA256:
         d0f253340d20cf69d4781b80088b6c2b00b0002e69ca0a50c9197c634bd1fcef    66277 non-free/binary-s390x/Packages.gz non-free/binary-test/Packages.gz
         0adc3569f322f7c993a39f471783aba9f91792789e57774ed2a28b3ecbbe0e0c    54196 non-free/binary-s390x/Packages.xz non-free/binary-test/Packages.xz
         d357305aec89074729f9c85a7f0c44061c75ed8db3db5e0e73f24a6da27e0879      121 non-free/binary-s390x/Release non-free/binary-test/Packages
      `;
      expect(() => {
        getPackageFromReleaseFile(invalidInRelease, 'non-free/binary-s390x/');
      }).toThrow('No valid package file found in release files');
    });
  });

  describe('downloadPackageFile', () => {
    let cacheDir: DirectoryResult | null;
    let extractionFolder: string;

    beforeEach(async () => {
      cacheDir = await dir({ unsafeCleanup: true });
      GlobalConfig.set({ cacheDir: cacheDir.path });

      extractionFolder = await fs.ensureCacheDir(cacheSubDir);
      downloadedPackageFile = upath.join(
        extractionFolder,
        `${toSha256(getComponentUrl(debBaseUrl, ...packageArgs))}.txt`,
      );
    });

    afterEach(async () => {
      await cacheDir?.cleanup();
    });

    it('should download the package file if it has not been downloaded before', async () => {
      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          fixturePackageHash,
          new Http('deb'),
        ),
      ).resolves.toEqual(true);

      const fileHash = await computeFileChecksum(downloadedPackageFile);
      expect(fileHash).toEqual(fixturePackageHash);
    });

    it('should download the package file if it has been modified', async () => {
      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      // write distinct cached file from fixturePackagesArchiveXzPath
      await fs.outputCacheFile(downloadedPackageFile, 'test');

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return the package file
      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          fixturePackageHash,
          new Http('deb'),
        ),
      ).resolves.toEqual(true);

      const fileHash = await computeFileChecksum(downloadedPackageFile);
      expect(fileHash).toEqual(fixturePackageHash);
    });

    it('should not download if the package file has not been modified', async () => {
      // write cached file from fixturePackagesArchiveXzPath
      await copyFile(fixturePackagesArchiveXzPath, downloadedPackageFile);

      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          fixturePackageHash,
          new Http('deb'),
        ),
      ).resolves.toEqual(false);
    });

    it('should download if the package file exists but is outdated and no hash is provided', async () => {
      // write distinct cached file from fixturePackagesArchiveXzPath
      await fs.outputCacheFile(downloadedPackageFile, 'test');

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return 200 to signal file has been modified
      httpMock
        .scope(debBaseUrl)
        .head(packageUrl)
        .reply(200, '', {
          'Last-Modified': new Date(
            Date.now() - 60 * 60 * 1000 * 24,
          ).toUTCString(),
        });

      // return the package file
      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          '', // empty hash
          new Http('deb'),
        ),
      ).resolves.toEqual(true);
    });

    it('should not download if the package file exists and is not outdated although no hash is provided', async () => {
      // write distinct cached file from fixturePackagesArchiveXzPath
      await fs.outputCacheFile(downloadedPackageFile, 'test');

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return 304 to signal file has not been modified
      httpMock.scope(debBaseUrl).head(packageUrl).reply(304, '', {});

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          '', // empty hash
          new Http('deb'),
        ),
      ).resolves.toEqual(false);
    });

    it('should download if the package file exists but we cannot validate whether it has been modified', async () => {
      // write distinct cached file from fixturePackagesArchiveXzPath
      await fs.outputCacheFile(downloadedPackageFile, 'test');

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return 304 to signal file has not been modified
      httpMock
        .scope(debBaseUrl)
        .head(packageUrl)
        .replyWithError('not available');

      // return the package file
      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          '', // empty hash
          new Http('deb'),
        ),
      ).resolves.toEqual(true);
    });

    it('should download even though the checksum is not provided', async () => {
      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return the package file
      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          '', // empty hash
          new Http('deb'),
        ),
      ).resolves.toEqual(true);

      const fileHash = await computeFileChecksum(downloadedPackageFile);
      expect(fileHash).toEqual(fixturePackageHash);
    });

    it('removes the partly downloaded file if the download fails', async () => {
      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithError('connection reset');

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          '',
          new Http('deb'),
        ),
      ).rejects.toThrow('connection reset');
      await expect(
        fs.cachePathExists(downloadedPackageFile),
      ).resolves.toBeFalse();
    });

    it('throw error if checksum does not match', async () => {
      const packageUrl = getPackageUrl('', ...packageArgs, 'xz');

      // return the package file
      httpMock
        .scope(debBaseUrl)
        .get(packageUrl)
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadPackageFile(
          joinUrlParts(debBaseUrl, packageUrl),
          downloadedPackageFile,
          'required-hash-value-from-InRelease-file', // assume value from inrelease file is provided
          new Http('deb'),
        ),
      ).rejects.toThrow('SHA256 checksum validation failed');
    });
  });

  describe('downloadAndExtractPackage', () => {
    const fixturePackagesArchivePath2 = Fixtures.getPath(`Packages2.gz`);
    let cacheDir: DirectoryResult | null;
    let extractionFolder: string;

    beforeEach(async () => {
      cacheDir = await dir({ unsafeCleanup: true });
      GlobalConfig.set({ cacheDir: cacheDir.path });

      extractionFolder = await fs.ensureCacheDir(cacheSubDir);
      downloadedPackageFile = upath.join(
        extractionFolder,
        `${toSha256(getComponentUrl(debBaseUrl, ...packageArgs))}.txt`,
      );
    });

    afterEach(async () => {
      await cacheDir?.cleanup();
    });

    it('should ignore error when fetching of InRelease or Release content fails', async () => {
      // return no InRelease content
      mockFetchInReleaseContent(
        'no-hash-value',
        ...packageArgs,
        true,
        '',
        'InRelease',
      );

      // return no Release content
      mockFetchInReleaseContent(
        'no-hash-value',
        ...packageArgs,
        true,
        '',
        'Release',
      );

      // provide mock for the Package.gz file as it is the default behavior
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs))
        .replyWithFile(200, fixturePackagesArchivePath2);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          extractedFile: downloadedPackageFile,
          lastTimestamp: expect.anything(),
        }),
      );
    });

    it('should fall back to no compression if release file only contains no compressed Package file', async () => {
      const fixturePackagesArchiveNoCompr = Fixtures.getPath(`Packages`);
      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveNoCompr,
      );

      // return InRelease file
      mockFetchInReleaseContent(
        fixturePackageHash,
        ...packageArgs,
        false,
        '',
        'InRelease',
      );

      // return uncompressed Package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, ''))
        .replyWithFile(200, fixturePackagesArchiveNoCompr);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          extractedFile: downloadedPackageFile,
          lastTimestamp: expect.anything(),
        }),
      );
    });

    it('should fall back to Release file if InRelease cannot be found', async () => {
      const fixturePackagesXzArchiveHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      // return no InRelease file
      mockFetchInReleaseContent('', ...packageArgs, true, '', 'InRelease');

      // return Release content
      mockFetchInReleaseContent(
        fixturePackagesXzArchiveHash,
        ...packageArgs,
        false,
        'xz',
        'Release',
      );

      // return package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'xz'))
        .replyWithFile(200, fixturePackagesArchiveXzPath);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          extractedFile: downloadedPackageFile,
          lastTimestamp: expect.anything(),
        }),
      );
    });

    it('should throw error when checksum validation fails', async () => {
      // return InRelease content
      mockFetchInReleaseContent(
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', // wrong hash
        ...packageArgs,
        false,
        'xz',
      );

      // return package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'xz'))
        .replyWithFile(200, fixturePackagesArchivePath2);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).rejects.toThrow(`SHA256 checksum validation failed`);
    });

    it('should default to downloading Package.gz when release file is fetched but package cannot be found', async () => {
      const fixturePackagesArchivePath = Fixtures.getPath('Packages.gz');

      // return InRelease content with bogus hash and no package info to trigger fallback to download of Package.gz file
      // based on old module behavior
      mockFetchInReleaseContent(
        'non-compliant-hash',
        ...packageArgs,
        false,
        'gz',
      );

      // return package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'gz'))
        .replyWithFile(200, fixturePackagesArchivePath);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          extractedFile: downloadedPackageFile,
          lastTimestamp: expect.anything(),
        }),
      );
    });

    it('should throw error for when extracting fails', async () => {
      vi.spyOn(fileUtils, 'extract').mockRejectedValueOnce(
        new Error('Extraction failed'),
      );

      const fixturePackagesArchiveHash2 = await computeFileChecksum(
        fixturePackagesArchivePath2,
      );

      // return InRelease content
      mockFetchInReleaseContent(
        fixturePackagesArchiveHash2,
        ...packageArgs,
        false,
        'gz',
      );

      // return package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'gz'))
        .replyWithFile(200, fixturePackagesArchivePath2);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).rejects.toThrow('Extraction failed');
    });

    it('removes a partly extracted file so the next lookup extracts again', async () => {
      const componentUrl = getComponentUrl(debBaseUrl, ...packageArgs);
      const fixturePackagesArchiveHash2 = await computeFileChecksum(
        fixturePackagesArchivePath2,
      );

      // first lookup: extraction writes a partial file, then fails
      vi.spyOn(fileUtils, 'extract').mockImplementationOnce(
        async (_compressedFile, _compression, outputFile) => {
          await fs.outputCacheFile(outputFile, 'Package: partial');
          throw new Error('Extraction failed');
        },
      );
      mockFetchInReleaseContent(
        fixturePackagesArchiveHash2,
        ...packageArgs,
        false,
        'gz',
      );
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'gz'))
        .replyWithFile(200, fixturePackagesArchivePath2);

      await expect(
        downloadAndExtractPackage(componentUrl, new Http('deb')),
      ).rejects.toThrow('Extraction failed');
      await expect(
        fs.cachePathExists(downloadedPackageFile),
      ).resolves.toBeFalse();

      // second lookup: release file is not modified and the compressed file
      // still matches its hash, so only extraction runs again
      httpMock
        .scope(debBaseUrl)
        .head(
          joinUrlParts(
            getBaseSuiteUrl(getComponentUrl('', ...packageArgs)),
            'InRelease',
          ),
        )
        .reply(304);

      await expect(
        downloadAndExtractPackage(componentUrl, new Http('deb')),
      ).resolves.toEqual({
        extractedFile: downloadedPackageFile,
        lastTimestamp: expect.any(Date),
      });
      const extracted = await fs.readCacheFile(downloadedPackageFile, 'utf8');
      expect(extracted).not.toBe('Package: partial');
      expect(extracted).toContain('Package: ');
    });

    it('should throw error if extracted file is missing', async () => {
      vi.spyOn(fileUtils, 'extract').mockResolvedValueOnce();

      const fixturePackagesArchiveHash2 = await computeFileChecksum(
        fixturePackagesArchivePath2,
      );

      // return InRelease content
      mockFetchInReleaseContent(
        fixturePackagesArchiveHash2,
        ...packageArgs,
        false,
        'gz',
      );

      // return package file
      httpMock
        .scope(debBaseUrl)
        .get(getPackageUrl('', ...packageArgs, 'gz'))
        .replyWithFile(200, fixturePackagesArchivePath2);

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).rejects.toThrow(`Missing metadata in extracted package index file!`);
    });

    it('should not download if package file already exists', async () => {
      const fixturePackagesArchiveNoCompr = Fixtures.getPath(`Packages`);
      downloadedPackageFile = upath.join(
        extractionFolder,
        `${toSha256(getComponentUrl(debBaseUrl, ...packageArgs))}.xz`,
      );

      const extractedFile = upath.join(
        extractionFolder,
        `${toSha256(getComponentUrl(debBaseUrl, ...packageArgs))}.txt`,
      );

      // write cached compressed package file
      await copyFile(fixturePackagesArchiveXzPath, downloadedPackageFile);

      // write cached extracted package file
      await copyFile(fixturePackagesArchiveNoCompr, extractedFile);

      const fixturePackageHash = await computeFileChecksum(
        fixturePackagesArchiveXzPath,
      );

      // return InRelease content
      mockFetchInReleaseContent(
        fixturePackageHash,
        ...packageArgs,
        false,
        'xz',
        'InRelease',
      );

      await expect(
        downloadAndExtractPackage(
          getComponentUrl(debBaseUrl, ...packageArgs),
          new Http('deb'),
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          extractedFile,
          lastTimestamp: expect.anything(),
        }),
      );
    });
  });
});
