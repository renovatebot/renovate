import { promisify } from 'node:util';
import { gzip as _gzip } from 'node:zlib';
import protobuf from 'protobufjs';
import upath from 'upath';
import { Fixtures } from '~test/fixtures.ts';
import * as httpMock from '~test/http-mock.ts';
import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { EXTERNAL_HOST_ERROR } from '../../../constants/error-messages.ts';
import { getPkgReleases } from '../index.ts';
import type { Module } from './bcr/registry.ts';
import { BazelDatasource } from './index.ts';

vi.mock('../../../util/fs/index.ts');

const gzip = promisify(_gzip);

const datasource = BazelDatasource.id;
const defaultRegistryUrl = BazelDatasource.bazelCentralRepoUrl;
const packageName = 'rules_foo';
const path = BazelDatasource.packageMetadataPath(packageName);

const mockMetadata = {
  versions: ['0.14.8', '0.14.9', '0.15.0', '0.16.0'],
  yanked_versions: {
    '0.15.0': 'yanked for security reasons',
  },
  homepage: 'https://github.com/foo/bar',
};

async function mockBcrCommitDates(modules: Module[]): Promise<void> {
  const root = await protobuf.load(
    upath.join(import.meta.dirname, 'bcr', 'registry.proto'),
  );
  const registry = root.lookupType('Registry').encode({ modules }).finish();
  httpMock
    .scope('https://registry.bazel.build')
    .get('/registry.pb.gz')
    .reply(200, await gzip(registry));
}

describe('modules/datasource/bazel/index', () => {
  describe('getReleases', () => {
    it('throws for error', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).replyWithError('error');
      await expect(getPkgReleases({ datasource, packageName })).rejects.toThrow(
        EXTERNAL_HOST_ERROR,
      );
    });

    it('returns null for 404', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(404);
      await expect(
        getPkgReleases({ datasource, packageName }),
      ).resolves.toBeNull();
    });

    it('returns null for empty result', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(200, {});
      await expect(
        getPkgReleases({ datasource, packageName }),
      ).resolves.toBeNull();
    });

    it('returns null for empty 200 OK', async () => {
      httpMock
        .scope(defaultRegistryUrl)
        .get(path)
        .reply(200, '{ "versions": [], "yanked_versions": {} }');
      await expect(
        getPkgReleases({ datasource, packageName }),
      ).resolves.toBeNull();
    });

    it('throws for 5xx', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(502);
      await expect(getPkgReleases({ datasource, packageName })).rejects.toThrow(
        EXTERNAL_HOST_ERROR,
      );
    });

    it('metadata without yanked versions', async () => {
      httpMock
        .scope(defaultRegistryUrl)
        .get(path)
        .reply(200, Fixtures.get('metadata-no-yanked-versions.json'));
      await mockBcrCommitDates([]);
      const res = await getPkgReleases({ datasource, packageName });
      expect(res).toEqual({
        registryUrl:
          'https://raw.githubusercontent.com/bazelbuild/bazel-central-registry/main',
        releases: [
          { version: '0.14.8' },
          { version: '0.14.9' },
          { version: '0.15.0' },
          { version: '0.16.0' },
        ],
        sourceUrl: 'https://github.com/foo/bar',
      });
    });

    it('metadata with yanked versions', async () => {
      httpMock
        .scope(defaultRegistryUrl)
        .get(path)
        .reply(200, Fixtures.get('metadata-with-yanked-versions.json'));
      await mockBcrCommitDates([]);
      const res = await getPkgReleases({ datasource, packageName });
      expect(res).toEqual({
        registryUrl:
          'https://raw.githubusercontent.com/bazelbuild/bazel-central-registry/main',
        releases: [
          { version: '0.14.8' },
          { version: '0.14.9' },
          { version: '0.15.0', isDeprecated: true },
          { version: '0.16.0' },
        ],
      });
    });
  });

  describe('release timestamps', () => {
    it('adds timestamps from the Bazel Central Registry', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(200, mockMetadata);
      await mockBcrCommitDates([
        {
          name: 'rules_bar',
          versions: [
            { version: '0.14.8', commit: { date: '2020-01-01T00:00:00Z' } },
          ],
        },
        {
          name: packageName,
          versions: [
            {
              version: '0.14.8',
              commit: { date: '2025-09-26T11:00:14+02:00' },
            },
            { version: '0.14.9', commit: { date: '2025-12-16T11:09:50Z' } },
            { version: '0.15.0', commit: undefined },
          ],
        },
      ]);

      const res = await getPkgReleases({ datasource, packageName });

      expect(res?.releases).toEqual([
        { version: '0.14.8', releaseTimestamp: '2025-09-26T09:00:14.000Z' },
        { version: '0.14.9', releaseTimestamp: '2025-12-16T11:09:50.000Z' },
        { version: '0.15.0', isDeprecated: true },
        { version: '0.16.0' },
      ]);
    });

    it('adds timestamps for https://bcr.bazel.build', async () => {
      httpMock
        .scope('https://bcr.bazel.build')
        .get(path)
        .reply(200, mockMetadata);
      await mockBcrCommitDates([
        {
          name: packageName,
          versions: [
            { version: '0.16.0', commit: { date: '2025-12-16T11:09:50Z' } },
          ],
        },
      ]);

      const res = await getPkgReleases({
        datasource,
        packageName,
        registryUrls: ['https://bcr.bazel.build/'],
      });

      expect(res?.releases).toEqual([
        { version: '0.14.8' },
        { version: '0.14.9' },
        { version: '0.15.0', isDeprecated: true },
        { version: '0.16.0', releaseTimestamp: '2025-12-16T11:09:50.000Z' },
      ]);
    });

    it('skips modules missing from the Bazel Central Registry', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(200, mockMetadata);
      await mockBcrCommitDates([]);

      const res = await getPkgReleases({ datasource, packageName });

      expect(res?.releases).toEqual([
        { version: '0.14.8' },
        { version: '0.14.9' },
        { version: '0.15.0', isDeprecated: true },
        { version: '0.16.0' },
      ]);
    });

    it('returns releases without timestamps if the registry dump fails', async () => {
      httpMock.scope(defaultRegistryUrl).get(path).reply(200, mockMetadata);
      httpMock
        .scope('https://registry.bazel.build')
        .get('/registry.pb.gz')
        .reply(404);

      const res = await getPkgReleases({ datasource, packageName });

      expect(res?.releases).toEqual([
        { version: '0.14.8' },
        { version: '0.14.9' },
        { version: '0.15.0', isDeprecated: true },
        { version: '0.16.0' },
      ]);
    });

    it('does not fetch timestamps for other registries', async () => {
      httpMock
        .scope('https://example.com')
        .get(`/registry${path}`)
        .reply(200, mockMetadata);

      const res = await getPkgReleases({
        datasource,
        packageName,
        registryUrls: ['https://example.com/registry'],
      });

      expect(res?.releases).toEqual([
        { version: '0.14.8' },
        { version: '0.14.9' },
        { version: '0.15.0', isDeprecated: true },
        { version: '0.16.0' },
      ]);
    });
  });

  describe('local file handling', () => {
    const mockFilePath = `/tmp/mock-registry/modules/${packageName}/metadata.json`;
    const localRegistryUrl = `file:///tmp/mock-registry`;

    beforeEach(() => {
      GlobalConfig.set({
        localDir: '/tmp/mock-registry',
      });
    });

    it('should handle local file correctly', async () => {
      vi.mocked(fs.readLocalFile).mockImplementation((file: string) => {
        if (file === mockFilePath) {
          return Promise.resolve(JSON.stringify(mockMetadata));
        }
        return Promise.resolve(null);
      });

      vi.mocked(fs.isValidLocalPath).mockImplementation((file: string) => {
        return file === mockFilePath;
      });

      const res = await getPkgReleases({
        datasource,
        packageName,
        registryUrls: [localRegistryUrl],
      });
      expect(res).toEqual({
        registryUrl: localRegistryUrl,
        releases: [
          { version: '0.14.8' },
          { version: '0.14.9' },
          { version: '0.15.0', isDeprecated: true },
          { version: '0.16.0' },
        ],
        sourceUrl: 'https://github.com/foo/bar',
      });
    });

    it('should return null for invalid file path', async () => {
      vi.mocked(fs.isValidLocalPath).mockImplementation(() => false);

      const res = await getPkgReleases({
        datasource,
        packageName,
        registryUrls: [localRegistryUrl],
      });
      expect(res).toBeNull();
    });

    it('should return null for empty file content', async () => {
      vi.mocked(fs.readLocalFile).mockImplementation((file: string) => {
        if (file === mockFilePath) {
          return Promise.resolve(null);
        }
        return Promise.resolve(null);
      });

      vi.mocked(fs.isValidLocalPath).mockImplementation((file: string) => {
        return file === mockFilePath;
      });

      const res = await getPkgReleases({
        datasource,
        packageName,
        registryUrls: [localRegistryUrl],
      });
      expect(res).toBeNull();
    });
  });
});
