import { codeBlock } from 'common-tags';
import * as httpMock from '~test/http-mock.ts';
import { Http } from '../../../util/http/index.ts';
import { VersionsEndpointCache, memCache } from './versions-endpoint-cache.ts';

const rubygems = new VersionsEndpointCache(new Http('rubygems'));

const fullBody = `${codeBlock`
    created_at: 2021-05-04T00:00:00.000Z
    ---
    foo 1.1.1 11111111111111111111111111111111
    bar 2.2.2 22222222222222222222222222222222
    baz 3.3.3 33333333333333333333333333333333
  `}\n`;

const registryUrl = 'https://rubygems.org';

describe('modules/datasource/rubygems/versions-endpoint-cache', () => {
  beforeEach(() => {
    memCache.clear();
  });

  describe('Full sync', () => {
    it('supports sequential access', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

      const foo = await rubygems.getVersions(registryUrl, 'foo');
      const bar = await rubygems.getVersions(registryUrl, 'bar');
      const baz = await rubygems.getVersions(registryUrl, 'baz');
      const qux = await rubygems.getVersions(registryUrl, 'qux');

      expect(foo.unwrap().val).toEqual(['1.1.1']);
      expect(bar.unwrap().val).toEqual(['2.2.2']);
      expect(baz.unwrap().val).toEqual(['3.3.3']);
      expect(qux.unwrap().err).toBe('package-not-found');

      expect(memCache.get('https://rubygems.org')?.unwrap().val).toMatchObject({
        contentTail: '33333333333333333333333333333333\n',
      });
    });

    it('supports concurrent access', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

      const [foo, bar, baz] = await Promise.all([
        rubygems.getVersions(registryUrl, 'foo'),
        rubygems.getVersions(registryUrl, 'bar'),
        rubygems.getVersions(registryUrl, 'baz'),
      ]);

      expect(foo.unwrap().val).toEqual(['1.1.1']);
      expect(bar.unwrap().val).toEqual(['2.2.2']);
      expect(baz.unwrap().val).toEqual(['3.3.3']);
    });

    it('handles 404', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(404);

      const res1 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res1.unwrap().err).toBe('unsupported-api');

      const res2 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res2.unwrap().err).toBe('unsupported-api');

      expect(memCache.size).toBe(1);
    });

    it('handles unknown error', async () => {
      httpMock
        .scope(registryUrl)
        .get('/versions')
        .replyWithError('Unknown error');

      await expect(rubygems.getVersions(registryUrl, 'foo')).rejects.toThrow(
        'Unknown error',
      );
      expect(memCache.size).toBe(0);
    });
  });

  describe('Delta sync', () => {
    beforeAll(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    beforeEach(() => {
      vi.setSystemTime(new Date('2021-05-04T00:00:00.000Z'));
    });

    it('refreshes after 15 minutes', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

      const res1 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res1.unwrap().val).toEqual(['1.1.1']);

      vi.advanceTimersByTime(15 * 60 * 1000);
      httpMock
        .scope(registryUrl)
        .get('/versions')
        .reply(
          206,
          `${codeBlock`
            33333333333333333333333333333333
            foo -1.1.1,1.2.3 44444444444444444444444444444444
          `}\n`,
        );

      const res2 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res2.unwrap().val).toEqual(['1.2.3']);

      expect(memCache.get('https://rubygems.org')?.unwrap().val).toMatchObject({
        contentTail: '44444444444444444444444444444444\n',
      });
    });

    it('handles tail-head mismatch', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

      const res1 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res1.unwrap().val).toEqual(['1.1.1']);

      vi.advanceTimersByTime(15 * 60 * 1000);
      httpMock
        .scope(registryUrl)
        .get('/versions')
        .reply(
          206,
          `${codeBlock`
            01010101010101010101010101010101
            foo -1.1.1,1.2.3 44444444444444444444444444444444
          `}\n`,
        )
        .get('/versions')
        .reply(
          200,
          `${codeBlock`
            created_at: 2021-05-04T00:00:00.000Z
            ---
            foo 1.2.3 11111111111111111111111111111111
            bar 2.2.2 22222222222222222222222222222222
            baz 3.3.3 01010101010101010101010101010101
          `}\n`,
        );

      const res2 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res2.unwrap().val).toEqual(['1.2.3']);

      expect(memCache.get('https://rubygems.org')?.unwrap().val).toMatchObject({
        contentTail: '01010101010101010101010101010101\n',
      });
    });

    it('handles full body response', async () => {
      httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

      const res1 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res1.unwrap().val).toEqual(['1.1.1']);

      vi.advanceTimersByTime(15 * 60 * 1000);
      httpMock
        .scope(registryUrl)
        .get('/versions')
        .reply(
          200,
          `${fullBody}foo -1.1.1,1.2.3 44444444444444444444444444444444\n`,
        );

      const res2 = await rubygems.getVersions(registryUrl, 'foo');
      expect(res2.unwrap().val).toEqual(['1.2.3']);

      expect(memCache.get('https://rubygems.org')?.unwrap().val).toMatchObject({
        contentTail: '44444444444444444444444444444444\n',
      });
    });

    describe('Error handling', () => {
      beforeEach(async () => {
        httpMock.scope(registryUrl).get('/versions').reply(200, fullBody);

        await rubygems.getVersions(registryUrl, 'foo');

        vi.advanceTimersByTime(15 * 60 * 1000);
      });

      it('handles 404', async () => {
        httpMock.scope(registryUrl).get('/versions').reply(404);

        const res1 = await rubygems.getVersions(registryUrl, 'foo');
        expect(res1.unwrap().err).toBe('unsupported-api');

        const res2 = await rubygems.getVersions(registryUrl, 'foo');
        expect(res2.unwrap().err).toBe('unsupported-api');
      });

      it('handles 416', async () => {
        httpMock
          .scope(registryUrl)
          .get('/versions')
          .reply(416)
          .get('/versions')
          .reply(
            200,
            `${codeBlock`
              created_at: 2021-05-05T00:00:00.000Z
              ---
              foo 9.9.9 99999999999999999999999999999999
            `}\n`,
          );

        const res = await rubygems.getVersions(registryUrl, 'foo');

        expect(res.unwrap().val).toEqual(['9.9.9']);
      });

      it('retries the same range after a failed delta sync', async () => {
        const range = `bytes=${fullBody.length - 33}-`;
        httpMock
          .scope(registryUrl)
          .matchHeader('range', range)
          .get('/versions')
          .replyWithError('Unknown error')
          .get('/versions')
          .reply(206, `${fullBody.slice(-33)}foo 1.2.3 ${'4'.repeat(32)}\n`);

        await expect(rubygems.getVersions(registryUrl, 'foo')).rejects.toThrow(
          'Unknown error',
        );

        const result = await rubygems.getVersions(registryUrl, 'foo');
        expect(result.unwrap().val).toEqual(['1.1.1', '1.2.3']);
      });
    });
  });
});
