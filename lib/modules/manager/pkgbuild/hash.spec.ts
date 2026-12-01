import type { DirectoryResult } from 'tmp-promise';
import { dir } from 'tmp-promise';
import * as httpMock from '~test/http-mock.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { computeChecksums } from './hash.ts';

const testContent = Buffer.from('hello pkgbuild');

describe('modules/manager/pkgbuild/hash', () => {
  let cacheDir: DirectoryResult;

  beforeEach(async () => {
    cacheDir = await dir({ unsafeCleanup: true });
    GlobalConfig.set({ cacheDir: cacheDir.path });
  });

  afterEach(() => cacheDir.cleanup());

  it('downloads file and computes all checksums', async () => {
    httpMock
      .scope('https://example.com')
      .get('/pkg-1.0.0.tar.gz')
      .reply(200, testContent);

    const result = await computeChecksums(
      'https://example.com/pkg-1.0.0.tar.gz',
    );

    expect(result.sha256).toHaveLength(64);
    expect(result.sha512).toHaveLength(128);
    expect(result.b2).toHaveLength(128);
    expect(result.md5).toHaveLength(32);
  });

  it('computes correct checksums', async () => {
    httpMock
      .scope('https://example.com')
      .get('/hello.tar.gz')
      .reply(200, testContent);

    const result = await computeChecksums('https://example.com/hello.tar.gz');

    expect(result).toEqual({
      sha256:
        '1a124a49ced790cba03d96887ddc64b24a2895d2c9963c61d9009d9670704417',
      sha512:
        '8983ce5a20912e635429c58458860bd769c1f765127526d28e21c151573f259b8328362fc66a93c6bd390adb9fb4fb3244010e8609158d5f92f0b5958b28d892',
      b2: '3b95bc15b56c3e3b08c25be0800856a95bd1d57d12fcfb6b341efbd501ba2300308b68b638a32eb87c549ef1a99733fe2c4ff30aa8eb89fcaa9a7e6809f2355d',
      md5: '614dd37e85dfd7b657e76fe2f1e45fe5',
    });
  });

  it('throws on HTTP error', async () => {
    httpMock
      .scope('https://example.com')
      .get('/error-1.0.0.tar.gz')
      .replyWithError('connection refused');

    await expect(
      computeChecksums('https://example.com/error-1.0.0.tar.gz'),
    ).rejects.toThrow('connection refused');
  });
});
