import { dir as tmpDir } from 'tmp-promise';
import type { MockInstance } from 'vitest';
import { GlobalConfig } from '../../../config/global.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import * as githubGraphql from '../../../util/github/graphql/index.ts';
import type { GithubTagsAndReleases } from '../../../util/github/graphql/query-by-name.ts';
import { GithubHttp } from '../../../util/http/github.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import {
  getGithubRepository,
  getGithubSource,
  getGithubTimestamps,
  isLaterTimestamp,
  storeGithubSource,
} from './github-timestamps.ts';

const http = new GithubHttp();
const repository = {
  packageName: 'foo/bar',
  registryUrl: 'https://github.com',
};
const namespace = 'datasource-go-github-timestamps';

function tagsAndReleases(
  partialResult: Partial<GithubTagsAndReleases>,
): GithubTagsAndReleases {
  return { tags: [], releases: [], failedNames: [], ...partialResult };
}

function tag(
  version: string,
  releaseTimestamp: string,
): GithubTagsAndReleases['tags'][number] {
  return {
    version,
    gitRef: version,
    hash: 'abc123',
    releaseTimestamp: releaseTimestamp as Timestamp,
  };
}

function release(
  version: string,
  releaseTimestamp: string,
): GithubTagsAndReleases['releases'][number] {
  return {
    version,
    releaseTimestamp: releaseTimestamp as Timestamp,
    url: `https://github.com/foo/bar/releases/tag/${version}`,
    id: 1,
    name: version,
    description: '',
  };
}

describe('modules/datasource/go/github-timestamps', () => {
  let queryByName: MockInstance<
    typeof githubGraphql.queryTagsAndReleasesByName
  >;
  let dirResult: Awaited<ReturnType<typeof tmpDir>>;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: new Date('2026-12-01T00:00:00Z'),
      shouldAdvanceTime: true,
    });
    queryByName = vi.spyOn(githubGraphql, 'queryTagsAndReleasesByName');
    memCache.init();
    dirResult = await tmpDir({ unsafeCleanup: true });
    await packageCache.init({ cacheDir: dirResult.path });
  });

  afterEach(async () => {
    vi.useRealTimers();
    GlobalConfig.reset();
    await packageCache.cleanup({});
    await dirResult.cleanup();
    memCache.reset();
  });

  describe('getGithubRepository', () => {
    it.each`
      sourceUrl                            | expected
      ${'https://github.com/foo/bar'}      | ${repository}
      ${'https://github.com/foo/bar.git/'} | ${repository}
      ${'https://gitlab.com/foo/bar'}      | ${null}
    `('getGithubRepository($sourceUrl)', ({ sourceUrl, expected }) => {
      expect(getGithubRepository(sourceUrl)).toEqual(expected);
    });
  });

  describe('isLaterTimestamp', () => {
    it.each`
      candidate                      | current                       | expected
      ${'2026-11-02T00:00:00Z'}      | ${'2026-11-01T00:00:00.000Z'} | ${true}
      ${'2026-11-01T00:00:00Z'}      | ${'2026-11-01T00:00:00.000Z'} | ${false}
      ${'2026-11-01T01:00:00+02:00'} | ${'2026-11-01T00:00:00.000Z'} | ${false}
      ${'2026-11-01T00:00:00Z'}      | ${null}                       | ${true}
      ${'2026-11-01T00:00:00Z'}      | ${undefined}                  | ${true}
    `(
      'isLaterTimestamp($candidate, $current) === $expected',
      ({ candidate, current, expected }) => {
        expect(isLaterTimestamp(candidate, current)).toBe(expected);
      },
    );
  });

  describe('getGithubSource', () => {
    it('returns the source stored for the module', async () => {
      await storeGithubSource(
        'github.com/foo/bar',
        { ...repository, tagPrefix: '' },
        true,
      );

      await expect(getGithubSource('github.com/foo/bar')).resolves.toEqual({
        ...repository,
        tagPrefix: '',
      });
    });

    it('reads the source from the package cache in a later run', async () => {
      await storeGithubSource('github.com/foo/bar', repository, true);
      memCache.init();

      await expect(getGithubSource('github.com/foo/bar')).resolves.toEqual(
        repository,
      );
    });

    it('keeps the source of a private module in memory only', async () => {
      await storeGithubSource('github.com/foo/bar', repository, false);
      const inRun = await getGithubSource('github.com/foo/bar');
      memCache.init();

      const laterRun = await getGithubSource('github.com/foo/bar');

      expect(inRun).toEqual(repository);
      expect(laterRun).toBeNull();
    });

    it('stores the source of a private module if cachePrivatePackages is enabled', async () => {
      GlobalConfig.set({ cachePrivatePackages: true });
      await storeGithubSource('github.com/foo/bar', repository, false);
      memCache.init();

      await expect(getGithubSource('github.com/foo/bar')).resolves.toEqual(
        repository,
      );
    });

    it('keeps the sources for different GOPROXY values apart', async () => {
      await storeGithubSource('github.com/foo/bar', repository, true);
      vi.stubEnv('GOPROXY', 'direct');

      await expect(getGithubSource('github.com/foo/bar')).resolves.toBeNull();
    });

    it('ignores invalid cache data', async () => {
      await packageCache.set(
        namespace,
        'source:github.com/foo/bar::',
        { packageName: 1 },
        30,
      );

      await expect(getGithubSource('github.com/foo/bar')).resolves.toBeNull();
    });
  });

  describe('getGithubTimestamps', () => {
    it('prefers the Release over the tag and returns null for names without a tag', async () => {
      queryByName.mockResolvedValueOnce(
        tagsAndReleases({
          tags: [
            tag('v1.0.0', '2026-11-01T00:00:00Z'),
            tag('v1.1.0', '2026-11-03T00:00:00Z'),
          ],
          releases: [release('v1.0.0', '2026-11-02T00:00:00.000Z')],
        }),
      );

      const res = await getGithubTimestamps(
        http,
        repository,
        [
          { name: 'v1.0.0', proxyTimestamp: undefined },
          { name: 'v1.1.0', proxyTimestamp: undefined },
          { name: 'v1.2.0', proxyTimestamp: undefined },
          { name: 'v1.2.0', proxyTimestamp: undefined },
        ],
        true,
      );

      expect(queryByName).toHaveBeenCalledExactlyOnceWith(repository, http, [
        'v1.0.0',
        'v1.1.0',
        'v1.2.0',
      ]);
      expect(res).toEqual(
        new Map([
          ['v1.0.0', '2026-11-02T00:00:00.000Z'],
          ['v1.1.0', '2026-11-03T00:00:00Z'],
          ['v1.2.0', null],
        ]),
      );
    });

    it('leaves out and does not cache names whose lookup failed', async () => {
      queryByName.mockResolvedValue(
        tagsAndReleases({ failedNames: ['v1.0.0'] }),
      );

      const first = await getGithubTimestamps(
        http,
        repository,
        [{ name: 'v1.0.0', proxyTimestamp: undefined }],
        true,
      );
      memCache.init();
      const second = await getGithubTimestamps(
        http,
        repository,
        [{ name: 'v1.0.0', proxyTimestamp: undefined }],
        true,
      );

      expect(first).toEqual(new Map());
      expect(second).toEqual(new Map());
      expect(queryByName).toHaveBeenCalledTimes(2);
    });

    it('returns no timestamps when the lookup throws', async () => {
      queryByName.mockRejectedValueOnce(new Error('unknown'));

      const res = await getGithubTimestamps(
        http,
        repository,
        [{ name: 'v1.0.0', proxyTimestamp: undefined }],
        true,
      );

      expect(res).toEqual(new Map());
    });

    it('does not look up a name twice in a run', async () => {
      queryByName.mockResolvedValueOnce(
        tagsAndReleases({ tags: [tag('v1.0.0', '2026-11-01T00:00:00Z')] }),
      );
      const requests = [{ name: 'v1.0.0', proxyTimestamp: undefined }];

      const [first, second] = await Promise.all([
        getGithubTimestamps(http, repository, requests, false),
        getGithubTimestamps(http, repository, requests, false),
      ]);

      expect(queryByName).toHaveBeenCalledOnce();
      expect(first).toEqual(new Map([['v1.0.0', '2026-11-01T00:00:00Z']]));
      expect(second).toEqual(first);
    });

    it('reuses the results of an earlier run', async () => {
      queryByName.mockResolvedValueOnce(
        tagsAndReleases({ tags: [tag('v1.0.0', '2026-11-01T00:00:00Z')] }),
      );
      const requests = [
        { name: 'v1.0.0', proxyTimestamp: undefined },
        { name: 'v1.1.0', proxyTimestamp: undefined },
      ];
      await getGithubTimestamps(http, repository, requests, true);
      memCache.init();

      const res = await getGithubTimestamps(http, repository, requests, true);

      expect(queryByName).toHaveBeenCalledOnce();
      expect(res).toEqual(
        new Map([
          ['v1.0.0', '2026-11-01T00:00:00.000Z'],
          ['v1.1.0', null],
        ]),
      );
    });

    it('only looks up the names which are not cached', async () => {
      queryByName
        .mockResolvedValueOnce(tagsAndReleases({}))
        .mockResolvedValueOnce(tagsAndReleases({}));
      await getGithubTimestamps(
        http,
        repository,
        [{ name: 'v1.0.0', proxyTimestamp: undefined }],
        true,
      );
      memCache.init();

      await getGithubTimestamps(
        http,
        repository,
        [
          { name: 'v1.0.0', proxyTimestamp: undefined },
          { name: 'v1.1.0', proxyTimestamp: undefined },
        ],
        true,
      );

      expect(queryByName).toHaveBeenLastCalledWith(repository, http, [
        'v1.1.0',
      ]);
    });

    it('does not cache the results of a private module', async () => {
      queryByName.mockResolvedValue(tagsAndReleases({}));
      const requests = [{ name: 'v1.0.0', proxyTimestamp: undefined }];
      await getGithubTimestamps(http, repository, requests, false);
      memCache.init();

      await getGithubTimestamps(http, repository, requests, false);

      expect(queryByName).toHaveBeenCalledTimes(2);
    });

    it('keeps settled results for days, old tags without a Release for a day and other results for 30 minutes', async () => {
      const setCache = vi.spyOn(packageCache, 'set');
      queryByName.mockResolvedValueOnce(
        tagsAndReleases({
          tags: [
            tag('v1.0.0', '2026-01-01T00:00:00Z'),
            tag('v1.1.0', '2026-11-01T00:00:00Z'),
            tag('v1.5.0', '2026-01-01T00:00:00Z'),
          ],
          releases: [release('v1.5.0', '2026-01-02T00:00:00Z')],
        }),
      );

      await getGithubTimestamps(
        http,
        repository,
        [
          // tag without a Release, created more than 90 days ago
          { name: 'v1.0.0', proxyTimestamp: undefined },
          // Release published more than 90 days ago
          { name: 'v1.5.0', proxyTimestamp: undefined },
          // found, and published less than 90 days ago
          {
            name: 'v1.1.0',
            proxyTimestamp: '2026-01-01T00:00:00.000Z' as Timestamp,
          },
          // not found, and committed more than 90 days ago
          {
            name: 'v1.2.0',
            proxyTimestamp: '2026-01-01T00:00:00.000Z' as Timestamp,
          },
          // not found, and committed less than 90 days ago
          {
            name: 'v1.3.0',
            proxyTimestamp: '2026-11-01T00:00:00.000Z' as Timestamp,
          },
          // not found, without a timestamp
          { name: 'v1.4.0', proxyTimestamp: undefined },
        ],
        true,
      );

      const ttls = Object.fromEntries(
        setCache.mock.calls.map(([, key, , ttl]) => [key, ttl]),
      );
      expect(ttls).toEqual({
        'tag:https://github.com:foo/bar:v1.0.0': 24 * 60,
        'tag:https://github.com:foo/bar:v1.5.0': 7 * 24 * 60,
        'tag:https://github.com:foo/bar:v1.1.0': 30,
        'tag:https://github.com:foo/bar:v1.2.0': 7 * 24 * 60,
        'tag:https://github.com:foo/bar:v1.3.0': 30,
        'tag:https://github.com:foo/bar:v1.4.0': 30,
      });
    });

    it('ignores invalid cache data', async () => {
      await packageCache.set(
        namespace,
        'tag:https://github.com:foo/bar:v1.0.0',
        { timestamp: 'invalid' },
        30,
      );
      queryByName.mockResolvedValueOnce(tagsAndReleases({}));

      const res = await getGithubTimestamps(
        http,
        repository,
        [{ name: 'v1.0.0', proxyTimestamp: undefined }],
        true,
      );

      expect(queryByName).toHaveBeenCalledOnce();
      expect(res).toEqual(new Map([['v1.0.0', null]]));
    });
  });
});
