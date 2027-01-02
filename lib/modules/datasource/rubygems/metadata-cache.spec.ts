import * as httpMock from '~test/http-mock.ts';
import * as _packageCache from '../../../util/cache/package/index.ts';
import { Http } from '../../../util/http/index.ts';
import { MetadataCache } from './metadata-cache.ts';

vi.mock('../../../util/cache/package/index.ts');
const packageCache = vi.mocked(_packageCache);

describe('modules/datasource/rubygems/metadata-cache', () => {
  const packageCacheMock = new Map<string, unknown>();

  beforeEach(() => {
    packageCacheMock.clear();

    packageCache.get.mockImplementation((ns, key) =>
      Promise.resolve(packageCacheMock.get(`${ns}::${key}`)),
    );

    packageCache.set.mockImplementation((ns, key, value) => {
      packageCacheMock.set(`${ns}::${key}`, value);
      return Promise.resolve();
    });
  });

  it.each`
    platform          | indexVersion
    ${undefined}      | ${'1.0.0'}
    ${'ruby'}         | ${'1.0.0'}
    ${'arm64-darwin'} | ${'1.0.0-arm64-darwin'}
  `(
    'preserves release metadata for platform $platform',
    async ({ platform, indexVersion }) => {
      const cache = new MetadataCache(new Http('test'));
      httpMock
        .scope('https://rubygems.org')
        .get('/api/v1/versions/foobar.json')
        .reply(200, [{ number: '1.0.0', platform, created_at: '2023-01-01' }])
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      const result = await cache.getRelease('https://rubygems.org', 'foobar', [
        indexVersion,
      ]);
      const cachedResult = await cache.getRelease(
        'https://rubygems.org',
        'foobar',
        [indexVersion],
      );

      expect(result.releases).toEqual([
        {
          version: '1.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          ...(platform ? { constraints: { platform: [platform] } } : {}),
        },
      ]);
      expect(cachedResult).toEqual(result);
      expect(packageCache.set).toHaveBeenCalledTimes(1);
    },
  );

  describe('builds for a single Ruby ABI', () => {
    const sha1 = `0123abcd1111${'0'.repeat(52)}`;
    const sha2 = `0123abcd4567${'0'.repeat(52)}`;
    const sha3 = `89abcdef${'0'.repeat(56)}`;

    const v1Versions = [
      { number: '1.0.0', platform: 'ruby', created_at: '2023-01-01' },
      { number: '1.0.0', platform: 'x86_64-linux', created_at: '2023-01-01' },
      {
        number: '1.0.0',
        platform: 'x86_64-linux',
        ruby_abi: '3.3',
        sha: sha1,
        created_at: '2023-01-01',
      },
      {
        number: '1.0.0',
        platform: 'x86_64-linux',
        ruby_abi: '3.4',
        sha: sha2,
        created_at: '2023-01-01',
      },
      {
        number: '1.1.0',
        platform: 'arm64-darwin',
        ruby_abi: '3.4',
        sha: sha3,
        created_at: '2023-02-01',
      },
    ];

    it('matches them to the compact index by content address', async () => {
      const cache = new MetadataCache(new Http('test'));
      httpMock
        .scope('https://rubygems.org')
        .get('/api/v1/versions/foobar.json')
        .reply(200, v1Versions)
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      // The second build gets a longer content address, because its first
      // eight characters are already taken by the first one.
      const result = await cache.getRelease('https://rubygems.org', 'foobar', [
        '1.0.0',
        '1.0.0-x86_64-linux',
        '1.0.0-0123abcd',
        '1.0.0-0123abcd4',
        '1.1.0-89abcdef',
      ]);

      expect(result.releases).toEqual([
        {
          version: '1.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          constraints: { platform: ['ruby'] },
        },
        {
          version: '1.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          constraints: { platform: ['x86_64-linux'] },
        },
        {
          version: '1.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          constraints: { platform: ['x86_64-linux'] },
        },
        {
          version: '1.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          constraints: { platform: ['x86_64-linux'] },
        },
        {
          version: '1.1.0',
          releaseTimestamp: '2023-02-01T00:00:00.000Z',
          constraints: { platform: ['arm64-darwin'] },
        },
      ]);
      expect(packageCache.set).toHaveBeenCalledTimes(1);
    });

    it('rejects metadata that misses a build from the compact index', async () => {
      const cache = new MetadataCache(new Http('test'));
      httpMock
        .scope('https://rubygems.org')
        .get('/api/v1/versions/foobar.json')
        .reply(200, v1Versions.slice(0, 4))
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      const versions = [
        '1.0.0',
        '1.0.0-x86_64-linux',
        '1.0.0-0123abcd',
        '1.0.0-0123abcd4',
        '1.1.0-89abcdef',
      ];
      const result = await cache.getRelease(
        'https://rubygems.org',
        'foobar',
        versions,
      );

      expect(result).toEqual({
        releases: versions.map((version) => ({ version })),
      });
      expect(packageCache.set).not.toHaveBeenCalled();
    });

    it('rejects metadata for a build without a SHA-256', async () => {
      const cache = new MetadataCache(new Http('test'));
      httpMock
        .scope('https://rubygems.org')
        .get('/api/v1/versions/foobar.json')
        .reply(200, [
          {
            number: '1.1.0',
            platform: 'arm64-darwin',
            ruby_abi: '3.4',
            created_at: '2023-02-01',
          },
        ])
        .get('/api/v1/gems/foobar.json')
        .reply(200, {});

      const result = await cache.getRelease('https://rubygems.org', 'foobar', [
        '1.1.0-89abcdef',
      ]);

      expect(result).toEqual({ releases: [{ version: '1.1.0-89abcdef' }] });
      expect(packageCache.set).not.toHaveBeenCalled();
    });
  });

  it('rejects metadata when the platform differs from the index', async () => {
    const cache = new MetadataCache(new Http('test'));
    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        { number: '1.0.0', platform: 'arm64-darwin', created_at: '2023-01-01' },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, {});

    const result = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0-x86_64-linux',
    ]);

    expect(result).toEqual({ releases: [{ version: '1.0.0-x86_64-linux' }] });
    expect(packageCache.set).not.toHaveBeenCalled();
  });

  it('fetches data', async () => {
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        {
          number: '1.0.0',
          created_at: '2021-01-01',
          metadata: {
            changelog_uri: 'https://v1.example.com/changelog',
            source_code_uri: 'https://v1.example.com/source',
          },
        },
        {
          number: '2.0.0',
          created_at: '2022-01-01',
          metadata: {
            changelog_uri: 'https://v2.example.com/changelog',
            source_code_uri: 'https://v2.example.com/source',
          },
        },
        {
          number: '3.0.0',
          created_at: '2023-01-01',
          metadata: {
            changelog_uri: 'https://v3.example.com/changelog',
            source_code_uri: 'https://v3.example.com/source',
          },
        },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, {
        name: 'foobar',
        created_at: '2023-01-01',
        changelog_uri: 'https://example.com/changelog',
        source_code_uri: 'https://example.com/source',
        homepage_uri: 'https://example.com',
      });

    const res = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0',
      '2.0.0',
      '3.0.0',
    ]);

    expect(res).toEqual({
      changelogUrl: 'https://example.com/changelog',
      sourceUrl: 'https://example.com/source',
      homepage: 'https://example.com',
      releases: [
        {
          version: '1.0.0',
          releaseTimestamp: '2021-01-01T00:00:00.000Z',
          changelogUrl: 'https://v1.example.com/changelog',
          sourceUrl: 'https://v1.example.com/source',
        },
        {
          version: '2.0.0',
          releaseTimestamp: '2022-01-01T00:00:00.000Z',
          changelogUrl: 'https://v2.example.com/changelog',
          sourceUrl: 'https://v2.example.com/source',
        },
        {
          version: '3.0.0',
          releaseTimestamp: '2023-01-01T00:00:00.000Z',
          changelogUrl: 'https://v3.example.com/changelog',
          sourceUrl: 'https://v3.example.com/source',
        },
      ],
    });
  });

  it('handles inconsistent data between versions and endpoint', async () => {
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        { number: '1.0.0', created_at: '2021-01-01' },
        { number: '2.0.0', created_at: '2022-01-01' },
        { number: '3.0.0', created_at: '2023-01-01' },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, {
        name: 'foobar',
        created_at: '2023-01-01',
        changelog_uri: 'https://example.com/changelog',
        source_code_uri: 'https://example.com/source',
        homepage_uri: 'https://example.com',
      });

    const res = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0',
      '2.0.0',
      '3.0.0',
      '4.0.0',
    ]);

    expect(res).toEqual({
      releases: [
        { version: '1.0.0' },
        { version: '2.0.0' },
        { version: '3.0.0' },
        { version: '4.0.0' },
      ],
    });
  });

  it('handles inconsistent data between cache and endpoint', async () => {
    packageCacheMock.set(
      'datasource-rubygems::metadata-cache:https://rubygems.org:foobar',
      {
        hash: '123',
        createdAt: '2021-01-01',
        data: {
          releases: [
            { version: '1.0.0' },
            { version: '2.0.0' },
            { version: '3.0.0' },
          ],
        },
      },
    );
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        { number: '1.0.0', created_at: '2021-01-01' },
        { number: '2.0.0', created_at: '2022-01-01' },
        { number: '3.0.0', created_at: '2023-01-01' },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, {
        name: 'foobar',
        created_at: '2023-01-01',
        changelog_uri: 'https://example.com/changelog',
        source_code_uri: 'https://example.com/source',
        homepage_uri: 'https://example.com',
      });

    const res = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0',
      '2.0.0',
      '3.0.0',
      '4.0.0',
    ]);

    expect(res).toEqual({
      releases: [
        { version: '1.0.0' },
        { version: '2.0.0' },
        { version: '3.0.0' },
      ],
    });
    expect(packageCache.set).toHaveBeenCalledExactlyOnceWith(
      'datasource-rubygems',
      'metadata-cache:https://rubygems.org:foobar',
      {
        createdAt: '2021-01-01',
        data: {
          releases: [
            { version: '1.0.0' },
            { version: '2.0.0' },
            { version: '3.0.0' },
          ],
        },
        hash: '123',
        isFallback: true,
      },
      24 * 60,
    );
  });

  it('returns cached data', async () => {
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        { number: '1.0.0', created_at: '2021-01-01' },
        { number: '2.0.0', created_at: '2022-01-01' },
        { number: '3.0.0', created_at: '2023-01-01' },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, { name: 'foobar' });

    const versions = ['1.0.0', '2.0.0', '3.0.0'];

    const res1 = await cache.getRelease(
      'https://rubygems.org',
      'foobar',
      versions,
    );
    const res2 = await cache.getRelease(
      'https://rubygems.org',
      'foobar',
      versions,
    );

    expect(res1).toEqual(res2);
    expect(packageCache.set).toHaveBeenCalledExactlyOnceWith(
      'datasource-rubygems',
      expect.any(String),
      expect.any(Object),
      expect.any(Number),
    );
  });

  it('fetches for stale key', async () => {
    const cache = new MetadataCache(new Http('test'));

    const oldVersions = [
      { number: '1.0.0', created_at: '2021-01-01' },
      { number: '2.0.0', created_at: '2022-01-01' },
    ];
    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, oldVersions)
      .get('/api/v1/gems/foobar.json')
      .reply(200, { name: 'foobar' });

    const res1 = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0',
      '2.0.0',
    ]);
    expect(res1).toMatchObject({
      releases: [{ version: '1.0.0' }, { version: '2.0.0' }],
    });

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(200, [
        ...oldVersions,
        { number: '3.0.0', created_at: '2023-01-01' },
      ])
      .get('/api/v1/gems/foobar.json')
      .reply(200, { name: 'foobar' });

    const res2 = await cache.getRelease('https://rubygems.org', 'foobar', [
      '1.0.0',
      '2.0.0',
      '3.0.0',
    ]);

    expect(res2).toMatchObject({
      releases: [
        { version: '1.0.0' },
        { version: '2.0.0' },
        { version: '3.0.0' },
      ],
    });
    expect(packageCache.set).toHaveBeenCalledTimes(2);
  });

  it('returns fallback results on 404', async () => {
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(404);

    const versions = ['1', '2', '3'];
    const res = await cache.getRelease(
      'https://rubygems.org',
      'foobar',
      versions,
    );

    expect(res).toEqual({
      releases: [{ version: '1' }, { version: '2' }, { version: '3' }],
    });
  });

  it('returns fallback result on unknown error', async () => {
    const cache = new MetadataCache(new Http('test'));

    httpMock
      .scope('https://rubygems.org')
      .get('/api/v1/versions/foobar.json')
      .reply(500);

    const versions = ['1', '2', '3'];
    const res = await cache.getRelease(
      'https://rubygems.org',
      'foobar',
      versions,
    );

    expect(res).toEqual({
      releases: [{ version: '1' }, { version: '2' }, { version: '3' }],
    });
  });
});
