import { codeBlock } from 'common-tags';
import * as httpMock from '~test/http-mock.ts';
import { rubyMarshal } from '~test/ruby-marshal.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import * as rubyVersioning from '../../versioning/ruby/index.ts';
import { getPkgReleases } from '../index.ts';
import { RubygemsDatasource } from './index.ts';
import { memCache } from './versions-endpoint-cache.ts';

const rubygemsOrgVersions = codeBlock`
  created_at: 2023-01-01T00:00:00.000Z
  ---
  foobar 1.0.0,2.0.0,3.0.0 01010101010101010101010101010101
`;

describe('modules/datasource/rubygems/index', () => {
  describe('getReleases', () => {
    beforeEach(() => {
      memCache.clear();
    });

    it('preserves timestamps for packages with generic and native releases', async () => {
      httpMock
        .scope('https://rubygems.org')
        .get('/versions')
        .reply(
          200,
          codeBlock`
          created_at: 2023-01-01T00:00:00.000Z
          ---
          foobar 1.0.0,1.0.0-arm64-darwin 01010101010101010101010101010101
        `,
        )
        .get('/api/v1/versions/foobar.json')
        .reply(200, [
          { number: '1.0.0', platform: 'ruby', created_at: '2023-01-01' },
          {
            number: '1.0.0',
            platform: 'arm64-darwin',
            created_at: '2023-01-02',
          },
        ])
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      const result = await new RubygemsDatasource().getReleases({
        packageName: 'foobar',
        registryUrl: 'https://rubygems.org',
      });

      expect(result).toEqual({
        releases: [
          {
            version: '1.0.0',
            releaseTimestamp: '2023-01-01T00:00:00.000Z',
            constraints: { platform: ['ruby'] },
          },
          {
            version: '1.0.0',
            releaseTimestamp: '2023-01-02T00:00:00.000Z',
            constraints: { platform: ['arm64-darwin'] },
          },
        ],
      });
    });

    it('returns null for missing pkg', async () => {
      httpMock
        .scope('https://example.com')
        .get('/api/v1/versions/foobar.json')
        .reply(200, [])
        .get('/info/foobar')
        .reply(200, '')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal([]));
      await expect(
        getPkgReleases({
          versioning: rubyVersioning.id,
          datasource: RubygemsDatasource.id,
          packageName: 'foobar',
          registryUrls: ['https://example.com'],
        }),
      ).resolves.toBeNull();
    });

    it('returns null for rubygems.org package miss', async () => {
      httpMock.scope('https://rubygems.org').get('/versions').reply(404);
      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: [],
      });
      expect(res).toBeNull();
    });

    it('returns a dep for rubygems.org package hit', async () => {
      httpMock
        .scope('https://rubygems.org')
        .get('/versions')
        .reply(200, rubygemsOrgVersions)
        .get('/api/v1/versions/foobar.json')
        .reply(200, [
          { number: '1.0.0', created_at: '2021-01-01' },
          { number: '2.0.0', created_at: '2022-01-01' },
          { number: '3.0.0', created_at: '2023-01-01' },
        ])
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: [],
      });

      expect(res).toEqual({
        registryUrl: 'https://rubygems.org',
        releases: [
          { version: '1.0.0', releaseTimestamp: '2021-01-01T00:00:00.000Z' },
          { version: '2.0.0', releaseTimestamp: '2022-01-01T00:00:00.000Z' },
          { version: '3.0.0', releaseTimestamp: '2023-01-01T00:00:00.000Z' },
        ],
      });
    });

    it('uses rubygems.org if no registry urls were provided', async () => {
      httpMock
        .scope('https://rubygems.org')
        .get('/versions')
        .reply(200, rubygemsOrgVersions)
        .get('/api/v1/gems/foobar.json')
        .reply(200, {})
        .get('/api/v1/versions/foobar.json')
        .reply(200, [
          { number: '1.0.0', created_at: '2021-01-01' },
          { number: '2.0.0', created_at: '2022-01-01' },
          { number: '3.0.0', created_at: '2023-01-01' },
        ]);

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: [],
      });

      expect(res).toEqual({
        registryUrl: 'https://rubygems.org',
        releases: [
          { version: '1.0.0', releaseTimestamp: '2021-01-01T00:00:00.000Z' },
          { version: '2.0.0', releaseTimestamp: '2022-01-01T00:00:00.000Z' },
          { version: '3.0.0', releaseTimestamp: '2023-01-01T00:00:00.000Z' },
        ],
      });
    });

    it('uses multiple source urls', async () => {
      httpMock
        .scope('https://registry-1.com/')
        .get('/api/v1/versions/foobar.json')
        .reply(404)
        .get('/info/foobar')
        .reply(404)
        .get('/api/v1/dependencies?gems=foobar')
        .reply(404);

      httpMock
        .scope('https://registry-2.com/nested/path')
        .get('/api/v1/gems/foobar.json')
        .reply(200, {})
        .get('/api/v1/versions/foobar.json')
        .reply(200, [
          { number: '1.0.0', created_at: '2021-01-01' },
          { number: '2.0.0', created_at: '2022-01-01' },
          { number: '3.0.0', created_at: '2023-01-01' },
        ]);

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: [
          'https://registry-1.com',
          'https://registry-2.com/nested/path',
        ],
      });

      expect(res).toEqual({
        registryUrl: 'https://registry-2.com/nested/path',
        releases: [
          { version: '1.0.0', releaseTimestamp: '2021-01-01T00:00:00.000Z' },
          { version: '2.0.0', releaseTimestamp: '2022-01-01T00:00:00.000Z' },
          { version: '3.0.0', releaseTimestamp: '2023-01-01T00:00:00.000Z' },
        ],
      });
    });

    it('falls back to dependencies API', async () => {
      httpMock
        .scope('https://example.com/')
        .get('/api/v1/versions/foobar.json')
        .reply(404, {})
        .get('/info/foobar')
        .reply(404)
        .get('/api/v1/dependencies?gems=foobar')
        .reply(
          200,
          rubyMarshal([
            { number: '1.0.0' },
            { number: '2.0.0' },
            { number: '3.0.0' },
          ]),
        );

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://example.com'],
      });

      expect(res).toEqual({
        registryUrl: 'https://example.com',
        releases: [
          { version: '1.0.0' },
          { version: '2.0.0' },
          { version: '3.0.0' },
        ],
      });
    });

    it('supports /info endpoint', async () => {
      httpMock
        .scope('https://example.com/')
        .get('/api/v1/versions/foobar.json')
        .reply(404)
        .get('/info/foobar')
        .reply(
          200,
          codeBlock`
            1.0.0 |checksum:aaa
            2.0.0 |checksum:bbb
            3.0.0 |checksum:ccc
          `,
        );

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://example.com'],
      });
      expect(res).toEqual({
        registryUrl: 'https://example.com',
        releases: [
          { version: '1.0.0' },
          { version: '2.0.0' },
          { version: '3.0.0' },
        ],
      });
    });

    it('errors when version request fails with server error', async () => {
      httpMock
        .scope('https://example.com/')
        .get('/api/v1/versions/foobar.json')
        .reply(500);

      await expect(
        getPkgReleases({
          versioning: rubyVersioning.id,
          datasource: RubygemsDatasource.id,
          packageName: 'foobar',
          registryUrls: ['https://example.com'],
        }),
      ).rejects.toThrow(ExternalHostError);
    });

    it('errors when dependencies request fails server error', async () => {
      httpMock
        .scope('https://example.com/')
        .get('/info/foobar')
        .reply(404)
        .get('/api/v1/versions/foobar.json')
        .reply(404)
        .get('/api/v1/dependencies?gems=foobar')
        .reply(500);

      await expect(
        getPkgReleases({
          versioning: rubyVersioning.id,
          datasource: RubygemsDatasource.id,
          packageName: 'foobar',
          registryUrls: ['https://example.com'],
        }),
      ).rejects.toThrow(ExternalHostError);
    });

    it('returns null for GitHub Packages package miss', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal([]));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toBeNull();
    });

    it('returns a dep for GitHub Packages package hit', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(
          200,
          rubyMarshal([
            { number: '1.0.0' },
            { number: '2.0.0' },
            { number: '3.0.0' },
          ]),
        );

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toEqual({
        registryUrl: 'https://rubygems.pkg.github.com/example',
        releases: [
          { version: '1.0.0' },
          { version: '2.0.0' },
          { version: '3.0.0' },
        ],
      });
    });
  });

  describe('dependencies endpoint decoding', () => {
    const dependenciesResponse = [
      {
        name: 'foobar',
        number: '1.0.0',
        platform: 'ruby',
        dependencies: [
          ['baz', '>= 1.0'],
          ['qux', '~> 2.0, < 3'],
        ],
      },
      { name: 'foobar', number: '1.0.1', platform: null, dependencies: [] },
      {
        name: 'foobar',
        number: '1.0.1',
        platform: 'java',
        dependencies: [['baz', '>= 1.0']],
      },
      { name: 'foobar', number: '2.0.0.rc1', platform: 'x86_64-linux' },
      {
        name: 'foobär-日本',
        number: '2.0.0',
        platform: 'ruby',
        dependencies: [['bäz-🙂', '>= 1.0']],
      },
    ];

    const dependenciesReleases = [
      { version: '1.0.0' },
      { version: '1.0.1' },
      { version: '2.0.0.rc1' },
      { version: '2.0.0' },
    ];

    beforeEach(() => {
      memCache.clear();
    });

    it('decodes the response of a GitHub Packages registry', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal(dependenciesResponse));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toEqual({
        registryUrl: 'https://rubygems.pkg.github.com/example',
        releases: dependenciesReleases,
      });
    });

    it('decodes the response of a GitLab registry', async () => {
      httpMock
        .scope('https://gitlab.com')
        .get(
          '/api/v4/projects/1/packages/rubygems/api/v1/dependencies?gems=foobar',
        )
        .reply(200, rubyMarshal(dependenciesResponse));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: [
          'https://gitlab.com/api/v4/projects/1/packages/rubygems',
        ],
      });

      expect(res).toEqual({
        registryUrl: 'https://gitlab.com/api/v4/projects/1/packages/rubygems',
        releases: dependenciesReleases,
      });
    });

    it('decodes the response when used as fallback', async () => {
      httpMock
        .scope('https://example.com')
        .get('/api/v1/versions/foobar.json')
        .reply(404)
        .get('/info/foobar')
        .reply(404)
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal(dependenciesResponse));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://example.com'],
      });

      expect(res).toEqual({
        registryUrl: 'https://example.com',
        releases: dependenciesReleases,
      });
    });

    it('decodes a non-ASCII version', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal([{ number: '1.0.0-é日本🙂' }]));

      const res = await getPkgReleases({
        versioning: 'loose',
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toEqual({
        registryUrl: 'https://rubygems.pkg.github.com/example',
        releases: [{ version: '1.0.0-é日本🙂' }],
      });
    });

    it('returns null when no entry has a version', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, rubyMarshal([{ number: 1 }]));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toBeNull();
    });

    it('returns null for a malformed body', async () => {
      httpMock
        .scope('https://rubygems.pkg.github.com/example')
        .get('/api/v1/dependencies?gems=foobar')
        .reply(200, Buffer.from('<html>not marshal</html>'));

      const res = await getPkgReleases({
        versioning: rubyVersioning.id,
        datasource: RubygemsDatasource.id,
        packageName: 'foobar',
        registryUrls: ['https://rubygems.pkg.github.com/example'],
      });

      expect(res).toBeNull();
    });
  });
});
