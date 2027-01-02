import * as httpMock from '~test/http-mock.ts';
import { GithubHttp, setBaseUrl } from '../../../util/http/github.ts';
import { getReleases } from './releases.ts';

describe('modules/platform/github/releases', () => {
  const apiHost = 'https://api.github.com';
  const http = new GithubHttp();
  const release = {
    id: 1,
    tag_name: 'v1.0.0',
    html_url: 'https://github.com/some/repo/releases/tag/v1.0.0',
    name: 'v1.0.0',
    body: 'some notes',
  };

  it('reads the first page of releases', async () => {
    httpMock
      .scope(apiHost)
      .get('/repos/some/repo/releases?per_page=100')
      .reply(200, [release]);

    const res = await getReleases(http, 'some/repo', {
      baseUrl: `${apiHost}/`,
    });

    expect(res).toEqual([release]);
  });

  it('falls back to the client base url', async () => {
    setBaseUrl('https://ghe.example.com/api/v3/');
    httpMock
      .scope('https://ghe.example.com')
      .get('/api/v3/repos/some/repo/releases?per_page=100')
      .reply(200, []);

    const res = await getReleases(http, 'some/repo');

    expect(res).toEqual([]);
  });
});
