import * as httpMock from '~test/http-mock.ts';
import { GithubHttp } from '../../http/github.ts';
import { fetchTagsAndReleasesByName } from './query-by-name.ts';

const http = new GithubHttp();

function release(tagName: string, isDraft = false): Record<string, unknown> {
  return {
    version: tagName,
    releaseTimestamp: '2026-11-02T00:00:00Z',
    isDraft,
    isPrerelease: false,
    url: `https://github.com/foo/bar/releases/tag/${tagName}`,
    id: 1,
    name: tagName,
    description: 'notes',
  };
}

describe('util/github/graphql/query-by-name', () => {
  it('looks up tags and releases by name', async () => {
    let requestBody: { query: string; variables: Record<string, string> } = {
      query: '',
      variables: {},
    };
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql', (body) => {
        requestBody = body;
        return true;
      })
      .reply(200, {
        data: {
          repository: {
            tag0: {
              version: 'v1.0.0',
              target: {
                type: 'Commit',
                oid: 'abc123',
                releaseTimestamp: '2026-11-01T00:00:00Z',
              },
            },
            release0: release('v1.0.0'),
            tag1: {
              version: 'v1.1.0',
              target: {
                type: 'Tag',
                target: { type: 'Commit', oid: 'def456' },
                tagger: { releaseTimestamp: '2026-11-03T00:00:00Z' },
              },
            },
            release1: release('v1.1.0', true),
            tag2: null,
            release2: null,
          },
        },
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0', 'v1.1.0', 'v1.2.0'],
    );

    expect(requestBody.variables).toEqual({
      owner: 'foo',
      name: 'bar',
      ref0: 'refs/tags/v1.0.0',
      tag0: 'v1.0.0',
      ref1: 'refs/tags/v1.1.0',
      tag1: 'v1.1.0',
      ref2: 'refs/tags/v1.2.0',
      tag2: 'v1.2.0',
    });
    expect(requestBody.query).toContain('tag2: ref(qualifiedName: $ref2)');
    expect(requestBody.query).toContain('release2: release(tagName: $tag2)');
    expect(res).toEqual({
      tags: [
        {
          version: 'v1.0.0',
          gitRef: 'v1.0.0',
          hash: 'abc123',
          releaseTimestamp: '2026-11-01T00:00:00Z',
        },
        {
          version: 'v1.1.0',
          gitRef: 'v1.1.0',
          hash: 'def456',
          releaseTimestamp: '2026-11-03T00:00:00Z',
        },
      ],
      releases: [
        {
          version: 'v1.0.0',
          releaseTimestamp: '2026-11-02T00:00:00.000Z',
          url: 'https://github.com/foo/bar/releases/tag/v1.0.0',
          id: 1,
          name: 'v1.0.0',
          description: 'notes',
        },
      ],
    });
  });

  it('uses the requested name for a tag', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, {
        data: {
          repository: {
            tag0: {
              version: 'refs/tags/sub/v1.0.0',
              target: {
                type: 'Commit',
                oid: 'abc123',
                releaseTimestamp: '2026-11-01T00:00:00Z',
              },
            },
            release0: null,
          },
        },
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['sub/v1.0.0'],
    );

    expect(res.tags).toMatchObject([{ version: 'sub/v1.0.0' }]);
  });

  it('splits many names into several queries', async () => {
    const names = Array.from({ length: 51 }, (_, i) => `v1.0.${i}`);
    httpMock
      .scope('https://github.example.com/api/')
      .post('/graphql')
      .reply(200, { data: { repository: {} } })
      .post('/graphql')
      .reply(200, { data: { repository: {} } });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar', registryUrl: 'https://github.example.com' },
      http,
      names,
    );

    expect(res).toEqual({ tags: [], releases: [] });
  });

  it('throws on GraphQL errors', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, {
        errors: [{ message: 'Could not resolve to a Repository' }],
      });

    await expect(
      fetchTagsAndReleasesByName({ packageName: 'foo/bar' }, http, ['v1.0.0']),
    ).rejects.toThrow(
      'GitHub GraphQL: failed to look up tags and releases by name',
    );
  });

  it('throws without repository data', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, { data: { repository: null } });

    await expect(
      fetchTagsAndReleasesByName({ packageName: 'foo/bar' }, http, ['v1.0.0']),
    ).rejects.toThrow('GitHub GraphQL: failed to obtain repository data');
  });
});
