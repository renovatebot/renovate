import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { GlobalConfig } from '../../../config/global.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { getForgejoTagTimestamps, getGiteaTagTimestamps } from './forgejo.ts';

function searchPath(owner: string, name: string, page = 1): string {
  return `/api/v1/packages/${owner}?type=container&q=${encodeURIComponent(name)}&limit=50&page=${page}`;
}

function versionsPath(owner: string, name: string, page = 1): string {
  return `/api/v1/packages/${owner}/container/${encodeURIComponent(name)}?limit=50&page=${page}`;
}

function nextLink(path: string): Record<string, string> {
  return { link: `<https://codeberg.org${path}>; rel="next"` };
}

describe('modules/datasource/docker/forgejo', () => {
  beforeEach(() => {
    hostRules.clear();
    GlobalConfig.reset();
  });

  describe('getForgejoTagTimestamps', () => {
    it('returns push times of tags, skipping digests and other packages', async () => {
      httpMock
        .scope('https://codeberg.org')
        .get(searchPath('forgejo', 'forgejo'))
        .reply(
          200,
          [
            {
              name: 'forgejo',
              version: '17',
              created_at: '2026-11-18T19:35:22+01:00',
            },
            {
              name: 'forgejo',
              version: 'sha256:9bed328efe',
              created_at: '2026-11-18T19:35:20+01:00',
            },
            {
              name: 'forgejo-runner',
              version: '12.0.0',
              created_at: '2026-11-17T10:00:00+01:00',
            },
            { name: 'forgejo', version: 'broken', created_at: null },
          ],
          nextLink(searchPath('forgejo', 'forgejo', 2)),
        )
        .get(searchPath('forgejo', 'forgejo', 2))
        .reply(200, [
          {
            name: 'forgejo',
            version: '17.0.0',
            created_at: '2026-10-15T18:37:35+02:00',
          },
          {
            name: 'forgejo',
            version: '17',
            created_at: '2026-10-15T18:37:30+02:00',
          },
        ]);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'forgejo/forgejo',
      });

      expect(res).toEqual(
        new Map([
          ['17', '2026-11-18T18:35:22.000Z'],
          ['17.0.0', '2026-10-15T16:37:35.000Z'],
        ]),
      );
    });

    it('stops after the maximum number of pages', async () => {
      const scope = httpMock.scope('https://codeberg.org');
      for (let page = 1; page <= 50; page++) {
        scope.get(searchPath('owner', 'image', page)).reply(
          200,
          [
            {
              name: 'image',
              version: `1.0.${page}`,
              created_at: '2026-01-01T00:00:00Z',
            },
          ],
          nextLink(searchPath('owner', 'image', page + 1)),
        );
      }

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'owner/image',
      });

      expect(res?.size).toBe(50);
    });

    it('lower-cases nested image names and uses registryApiUrl', async () => {
      httpMock
        .scope('https://forgejo.example.com')
        .get(searchPath('owner', 'group/image'))
        .reply(200, [
          {
            name: 'group/image',
            version: '1.0.0',
            created_at: '2026-01-01T00:00:00Z',
          },
        ]);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://registry.example.com',
        dockerRepository: 'Owner/Group/Image',
        registryApiUrl: 'https://forgejo.example.com/api/v1',
      });

      expect(res).toEqual(new Map([['1.0.0', '2026-01-01T00:00:00.000Z']]));
    });

    it('returns null for images without an owner', async () => {
      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'image',
      });

      expect(res).toBeNull();
    });

    it('throws when the API fails', async () => {
      httpMock
        .scope('https://codeberg.org')
        .get(searchPath('owner', 'image'))
        .reply(500);

      await expect(
        getForgejoTagTimestamps({
          registryHost: 'https://codeberg.org',
          dockerRepository: 'owner/image',
        }),
      ).rejects.toThrow('Request failed with status code 500');
    });
  });

  describe('credentials', () => {
    const okBody = [
      { name: 'image', version: '1.0.0', created_at: '2026-01-01T00:00:00Z' },
    ];

    it('uses a forgejo host rule for the API', async () => {
      hostRules.add({
        matchHost: 'codeberg.org',
        hostType: 'forgejo',
        token: 'api-token',
      });
      hostRules.add({
        matchHost: 'codeberg.org',
        hostType: 'docker',
        username: 'user',
        password: 'registry-token',
      });
      httpMock
        .scope('https://codeberg.org', {
          reqheaders: { authorization: 'Bearer api-token' },
        })
        .get(searchPath('owner', 'image'))
        .reply(200, okBody);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'owner/image',
      });

      expect(res?.size).toBe(1);
    });

    it('falls back to the registry username and password', async () => {
      hostRules.add({
        matchHost: 'codeberg.org',
        hostType: 'docker',
        username: 'user',
        password: 'registry-token',
      });
      httpMock
        .scope('https://codeberg.org', {
          reqheaders: {
            authorization: `Basic ${Buffer.from('user:registry-token').toString('base64')}`,
          },
        })
        .get(searchPath('owner', 'image'))
        .reply(200, okBody);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'owner/image',
      });

      expect(res?.size).toBe(1);
    });

    it('falls back to the registry token', async () => {
      hostRules.add({
        matchHost: 'codeberg.org',
        hostType: 'docker',
        token: 'registry-token',
      });
      httpMock
        .scope('https://codeberg.org', {
          reqheaders: { authorization: 'Bearer registry-token' },
        })
        .get(searchPath('owner', 'image'))
        .reply(200, okBody);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'owner/image',
      });

      expect(res?.size).toBe(1);
    });

    it('sends no credentials when the registry has none', async () => {
      httpMock
        .scope('https://codeberg.org', { badheaders: ['authorization'] })
        .get(searchPath('owner', 'image'))
        .reply(200, okBody);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://codeberg.org',
        dockerRepository: 'owner/image',
      });

      expect(res?.size).toBe(1);
    });

    it('does not send registry credentials to an API on another host', async () => {
      hostRules.add({
        matchHost: 'registry.example.com',
        hostType: 'docker',
        token: 'registry-token',
      });
      httpMock
        .scope('https://forgejo.example.com', {
          badheaders: ['authorization'],
        })
        .get(searchPath('owner', 'image'))
        .reply(200, okBody);

      const res = await getForgejoTagTimestamps({
        registryHost: 'https://registry.example.com',
        dockerRepository: 'owner/image',
        registryApiUrl: 'https://forgejo.example.com/api/v1',
      });

      expect(res?.size).toBe(1);
    });
  });

  describe('cache', () => {
    const config = {
      registryHost: 'https://codeberg.org',
      dockerRepository: 'owner/image',
    };
    const cacheNamespace = 'datasource-docker-package-timestamps';
    const cacheKey = buildCacheKey(
      'forgejo',
      'https://codeberg.org/api/v1',
      'owner',
      'image',
    );
    const body = [
      { name: 'image', version: 'latest', created_at: '2026-03-01T00:00:00Z' },
      { name: 'image', version: '1.1.0', created_at: '2026-02-01T00:00:00Z' },
    ];

    it('stops paging at known timestamps', async () => {
      vi.spyOn(packageCache, 'get').mockResolvedValueOnce({
        latest: '2026-02-01T00:00:00.000Z',
        '1.1.0': '2026-02-01T00:00:00.000Z',
        '1.0.0': '2026-01-01T00:00:00.000Z',
      });
      const setCache = vi.spyOn(packageCache, 'set').mockResolvedValueOnce();
      httpMock
        .scope('https://codeberg.org')
        .get(searchPath('owner', 'image'))
        .reply(200, body, nextLink(searchPath('owner', 'image', 2)));

      const res = await getForgejoTagTimestamps(config);

      const expected = {
        latest: '2026-03-01T00:00:00.000Z',
        '1.1.0': '2026-02-01T00:00:00.000Z',
        '1.0.0': '2026-01-01T00:00:00.000Z',
      };
      expect(res).toEqual(new Map(Object.entries(expected)));
      expect(setCache).toHaveBeenCalledExactlyOnceWith(
        cacheNamespace,
        cacheKey,
        expected,
        129600,
      );
    });

    it.each`
      cachePrivatePackages | calls
      ${false}             | ${0}
      ${true}              | ${1}
    `(
      'uses the cache $calls times with credentials and cachePrivatePackages=$cachePrivatePackages',
      async ({ cachePrivatePackages, calls }) => {
        GlobalConfig.set({ cachePrivatePackages });
        hostRules.add({
          matchHost: 'codeberg.org',
          hostType: 'forgejo',
          token: 'api-token',
        });
        const getCache = vi
          .spyOn(packageCache, 'get')
          .mockResolvedValue(undefined);
        const setCache = vi.spyOn(packageCache, 'set').mockResolvedValue();
        httpMock
          .scope('https://codeberg.org')
          .get(searchPath('owner', 'image'))
          .reply(200, body);

        const res = await getForgejoTagTimestamps(config);

        expect(res?.size).toBe(2);
        expect(getCache).toHaveBeenCalledTimes(calls);
        expect(setCache).toHaveBeenCalledTimes(calls);
      },
    );
  });

  describe('getGiteaTagTimestamps', () => {
    it('lists the versions of the package', async () => {
      hostRules.add({
        matchHost: 'gitea.example.com',
        hostType: 'gitea',
        token: 'gitea-token',
      });
      httpMock
        .scope('https://gitea.example.com', {
          reqheaders: { authorization: 'Bearer gitea-token' },
        })
        .get(versionsPath('owner', 'group/image'))
        .reply(200, [
          {
            name: 'group/image',
            version: '1.0.0',
            created_at: '2026-01-01T00:00:00Z',
          },
        ]);

      const res = await getGiteaTagTimestamps({
        registryHost: 'https://gitea.example.com',
        dockerRepository: 'owner/group/image',
      });

      expect(res).toEqual(new Map([['1.0.0', '2026-01-01T00:00:00.000Z']]));
    });

    it('searches packages when the versions endpoint is missing', async () => {
      httpMock
        .scope('https://gitea.example.com')
        .get(versionsPath('owner', 'image'))
        .reply(404)
        .get(searchPath('owner', 'image'))
        .reply(200, [
          {
            name: 'image',
            version: '1.0.0',
            created_at: '2026-01-01T00:00:00Z',
          },
        ]);

      const res = await getGiteaTagTimestamps({
        registryHost: 'https://gitea.example.com',
        dockerRepository: 'owner/image',
      });

      expect(res).toEqual(new Map([['1.0.0', '2026-01-01T00:00:00.000Z']]));
    });
  });
});
