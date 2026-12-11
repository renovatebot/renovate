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

function tag(): Record<string, unknown> {
  return {
    version: 'ignored',
    target: {
      type: 'Commit',
      oid: 'abc123',
      releaseTimestamp: '2026-11-01T00:00:00Z',
    },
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
      failedNames: [],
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

    expect(res).toEqual({ tags: [], releases: [], failedNames: [] });
  });

  it('gives up on all names after an error which a smaller query cannot avoid', async () => {
    const names = Array.from({ length: 51 }, (_, i) => `v1.0.${i}`);
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, {
        errors: [{ message: 'Could not resolve to a Repository' }],
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      names,
    );

    expect(res).toEqual({ tags: [], releases: [], failedNames: names });
  });

  it('gives up on the names without repository data', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, { data: { repository: null } });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0'],
    );

    expect(res).toEqual({ tags: [], releases: [], failedNames: ['v1.0.0'] });
  });

  it('splits a failed query until single names', async () => {
    const names: string[][] = [];
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql', (body: { variables: Record<string, string> }) => {
        names.push(Object.values(body.variables).slice(2));
        return true;
      })
      .times(5)
      .reply((_uri, body) => {
        const { variables } = body as { variables: Record<string, string> };
        // the queries for more than one name fail
        if (variables.tag1) {
          return [502];
        }
        return [200, { data: { repository: { tag0: tag(), release0: null } } }];
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0', 'v1.1.0', 'v1.2.0'],
    );

    expect(names).toEqual([
      [
        'refs/tags/v1.0.0',
        'v1.0.0',
        'refs/tags/v1.1.0',
        'v1.1.0',
        'refs/tags/v1.2.0',
        'v1.2.0',
      ],
      ['refs/tags/v1.0.0', 'v1.0.0', 'refs/tags/v1.1.0', 'v1.1.0'],
      ['refs/tags/v1.0.0', 'v1.0.0'],
      ['refs/tags/v1.1.0', 'v1.1.0'],
      ['refs/tags/v1.2.0', 'v1.2.0'],
    ]);
    expect(res.tags.map(({ version }) => version)).toEqual([
      'v1.0.0',
      'v1.1.0',
      'v1.2.0',
    ]);
    expect(res.failedNames).toBeEmptyArray();
  });

  it('gives up on a single name whose query fails, and on the names after it', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .times(2)
      .reply(502);

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0', 'v1.1.0'],
    );

    expect(res).toEqual({
      tags: [],
      releases: [],
      failedNames: ['v1.0.0', 'v1.1.0'],
    });
  });

  it('keeps the data of a response with errors, and gives up on the fields the errors name', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, {
        data: {
          repository: {
            tag0: tag(),
            release0: release('v1.0.0'),
            tag1: null,
            release1: null,
            tag2: tag(),
            release2: null,
          },
        },
        errors: [
          { message: 'Resource limits exceeded', path: ['repository', 'tag1'] },
          {
            message: 'Resource limits exceeded',
            path: ['repository', 'release2'],
          },
        ],
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0', 'v1.1.0', 'v1.2.0'],
    );

    expect(res.tags.map(({ version }) => version)).toEqual(['v1.0.0']);
    expect(res.releases.map(({ version }) => version)).toEqual(['v1.0.0']);
    expect(res.failedNames).toEqual(['v1.1.0', 'v1.2.0']);
  });

  it('repeats the names which an error without a field may belong to', async () => {
    httpMock
      .scope('https://api.github.com/')
      .post('/graphql')
      .reply(200, {
        data: {
          repository: {
            tag0: tag(),
            release0: release('v1.0.0'),
            tag1: tag(),
            release1: null,
            tag2: null,
            release2: null,
          },
        },
        errors: [
          { message: 'Something went wrong while executing your query.' },
        ],
      })
      .post('/graphql')
      .reply(200, { data: { repository: { tag0: tag(), release0: null } } })
      .post('/graphql')
      .reply(200, {
        data: { repository: { tag0: null, release0: null } },
        errors: [
          {
            message: 'Something went wrong while executing your query.',
            path: ['repository', 'release0'],
          },
        ],
      });

    const res = await fetchTagsAndReleasesByName(
      { packageName: 'foo/bar' },
      http,
      ['v1.0.0', 'v1.1.0', 'v1.2.0'],
    );

    expect(res.tags.map(({ version }) => version)).toEqual([
      'v1.0.0',
      'v1.1.0',
    ]);
    expect(res.failedNames).toEqual(['v1.2.0']);
  });
});
