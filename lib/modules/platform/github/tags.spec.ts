import * as httpMock from '~test/http-mock.ts';
import { GithubHttp, setBaseUrl } from '../../../util/http/github.ts';
import { getTags } from './tags.ts';

describe('modules/platform/github/tags', () => {
  const apiHost = 'https://api.github.com';
  const http = new GithubHttp();

  it('reads the tag names of the first page', async () => {
    httpMock
      .scope(apiHost)
      .get('/repos/some/repo/tags?per_page=100')
      .reply(200, [{ name: 'v1.0.1' }, { name: 'v1.0.0' }]);

    const res = await getTags(http, 'some/repo', { baseUrl: `${apiHost}/` });

    expect(res).toEqual(['v1.0.1', 'v1.0.0']);
  });

  it('falls back to the client base url', async () => {
    setBaseUrl('https://ghe.example.com/api/v3/');
    httpMock
      .scope('https://ghe.example.com')
      .get('/api/v3/repos/some/repo/tags?per_page=100')
      .reply(200, []);

    const res = await getTags(http, 'some/repo');

    expect(res).toEqual([]);
  });
});
