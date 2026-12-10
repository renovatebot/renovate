import { Fixtures } from '~test/fixtures.ts';
import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { EXTERNAL_HOST_ERROR } from '../../../constants/error-messages.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { rawExec } from '../../../util/exec/common.ts';
import { Json } from '../../../util/schema-utils/index.ts';
import { getPkgReleases } from '../index.ts';
import { HexDatasource } from './index.ts';

const certifiResponse = Fixtures.get('certifi.json');
const privatePackageResponse = Fixtures.get('private_package.json');

const baseUrl = 'https://hex.pm/api';
const datasource = HexDatasource.id;
describe('modules/datasource/hex/index', () => {
  beforeEach(() => {
    memCache.init();
  });

  afterEach(() => {
    memCache.reset();
  });

  describe('getReleases', () => {
    it('returns null for empty result', async () => {
      httpMock.scope(baseUrl).get('/packages/non_existent_package').reply(200);
      await expect(
        getPkgReleases({
          datasource,
          packageName: 'non_existent_package',
        }),
      ).resolves.toBeNull();
    });

    it('returns null for missing fields', async () => {
      httpMock
        .scope(baseUrl)
        .get('/packages/non_existent_package')
        .reply(200, {});
      await expect(
        getPkgReleases({
          datasource,
          packageName: 'non_existent_package',
        }),
      ).resolves.toBeNull();
    });

    it('returns null for 404', async () => {
      httpMock.scope(baseUrl).get('/packages/some_package').reply(404);
      await expect(
        getPkgReleases({ datasource, packageName: 'some_package' }),
      ).resolves.toBeNull();
    });

    it('returns null for 401', async () => {
      httpMock.scope(baseUrl).get('/packages/some_package').reply(401);
      await expect(
        getPkgReleases({ datasource, packageName: 'some_package' }),
      ).resolves.toBeNull();
    });

    it('throws for 429', async () => {
      httpMock.scope(baseUrl).get('/packages/some_crate').reply(429);
      await expect(
        getPkgReleases({ datasource, packageName: 'some_crate' }),
      ).rejects.toThrow(EXTERNAL_HOST_ERROR);
    });

    it('throws for 5xx', async () => {
      httpMock.scope(baseUrl).get('/packages/some_crate').reply(502);
      await expect(
        getPkgReleases({ datasource, packageName: 'some_crate' }),
      ).rejects.toThrow(EXTERNAL_HOST_ERROR);
    });

    it('returns null for unknown error', async () => {
      httpMock.scope(baseUrl).get('/packages/some_package').replyWithError('');
      await expect(
        getPkgReleases({ datasource, packageName: 'some_package' }),
      ).resolves.toBeNull();
    });

    it('returns null with wrong auth token', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: {
            authorization: 'abc',
          },
        })
        .get('/packages/certifi')
        .reply(401);

      hostRules.add({
        authType: 'Token-Only',
        token: 'abc',
      });

      const res = await getPkgReleases({
        datasource,
        packageName: 'certifi',
      });

      expect(res).toBeNull();
    });

    it('processes real data', async () => {
      httpMock
        .scope(baseUrl)
        .get('/packages/certifi')
        .reply(200, certifiResponse);
      const res = await getPkgReleases({
        datasource,
        packageName: 'certifi',
      });
      expect(res).toMatchObject({
        releases: [
          {
            version: '0.1.1',
            isDeprecated: true,
            releaseTimestamp: '2015-09-10T13:58:55.620Z',
          },
          { version: '0.2.0' },
          { version: '0.3.0' },
          { version: '0.4.0' },
          { version: '0.5.0' },
          { version: '0.6.0' },
          { version: '0.7.0' },
          { version: '1.0.0' },
          { version: '1.1.0' },
          { version: '1.2.0' },
          { version: '1.2.1' },
          { version: '2.0.0' },
          { version: '2.1.0' },
          { version: '2.2.0' },
          { version: '2.3.0' },
          { version: '2.3.1' },
          { version: '2.4.1' },
          { version: '2.4.2' },
          { version: '2.5.1' },
          {
            version: '2.5.2',
            releaseTimestamp: '2020-03-04T14:54:16.283Z',
          },
        ],
      });
    });

    it('process public repo without auth', async () => {
      httpMock
        .scope(baseUrl)
        .get('/packages/certifi')
        .reply(200, certifiResponse);
      const res = await getPkgReleases({
        datasource,
        packageName: 'certifi',
      });
      expect(res).toMatchObject({
        releases: [
          { version: '0.1.1' },
          { version: '0.2.0' },
          { version: '0.3.0' },
          { version: '0.4.0' },
          { version: '0.5.0' },
          { version: '0.6.0' },
          { version: '0.7.0' },
          { version: '1.0.0' },
          { version: '1.1.0' },
          { version: '1.2.0' },
          { version: '1.2.1' },
          { version: '2.0.0' },
          { version: '2.1.0' },
          { version: '2.2.0' },
          { version: '2.3.0' },
          { version: '2.3.1' },
          { version: '2.4.1' },
          { version: '2.4.2' },
          { version: '2.5.1' },
          { version: '2.5.2' },
        ],
      });
    });

    it('extracts depreceated info', async () => {
      httpMock
        .scope(baseUrl)
        .get('/packages/certifi')
        .reply(200, certifiResponse);
      const res = await getPkgReleases({
        datasource,
        packageName: 'certifi',
      });
      expect(res?.releases.some((rel) => rel.isDeprecated)).toBeTrue();
    });

    it('handles a package with no html_url and no github link', async () => {
      httpMock
        .scope(baseUrl)
        .get('/packages/no_links')
        .reply(200, {
          releases: [
            { version: '1.0.0', inserted_at: '2021-08-04T15:26:26.500Z' },
          ],
        });
      const res = await getPkgReleases({ datasource, packageName: 'no_links' });
      expect(res).toEqual({
        registryUrl: 'https://hex.pm',
        releases: [
          { version: '1.0.0', releaseTimestamp: '2021-08-04T15:26:26.500Z' },
        ],
      });
    });

    it('processes a private repo with auth', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: {
            authorization: 'abc',
          },
        })
        .get('/repos/renovate_test/packages/private_package')
        .reply(200, privatePackageResponse);

      hostRules.add({
        authType: 'Token-Only',
        token: 'abc',
      });

      const result = await getPkgReleases({
        datasource,
        packageName: 'private_package:renovate_test',
      });

      expect(result).toEqual({
        homepage: 'https://hex.pm/packages/renovate_test/private_package',
        sourceUrl: 'https://github.com/renovate_test/private_package',
        registryUrl: 'https://hex.pm',
        releases: [
          { releaseTimestamp: '2021-08-04T15:26:26.500Z', version: '0.1.0' },
          { releaseTimestamp: '2021-08-04T17:46:00.274Z', version: '0.1.1' },
        ],
      });
    });
  });

  describe('getReleases (V2 protocol)', () => {
    const customRegistryUrl = 'https://repo.custom-registry.example.com';

    it.each([
      ['https://repo.hex.pm', 'pkg', 'hexpm'],
      ['https://repo.hex.pm:443', 'pkg:org', 'org'],
    ])(
      'passes Hex.pm records and key lists to the client (%s)',
      async (registryUrl, packageName, repository) => {
        const path =
          repository === 'org' ? '/repos/org/packages/pkg' : '/packages/pkg';
        httpMock
          .scope(registryUrl)
          .get(path)
          .reply(200, 'record', { 'x-hex-freshness': 'proof' })
          .get('/keys/intermediate')
          .reply(200, 'intermediate')
          .get('/keys/signing')
          .reply(200, 'signing');
        const releases = [
          { version: '1.0.0', isDeprecated: true },
          { version: '2.0.0' },
        ];
        vi.mocked(rawExec).mockResolvedValueOnce({
          stdout: JSON.stringify(releases),
          stderr: '',
        });
        const result = await new HexDatasource().getReleases({
          registryUrl,
          packageName,
        });
        expect(result).toEqual({ releases });
        expect(Json.parse(vi.mocked(rawExec).mock.lastCall?.[1].input)).toEqual(
          {
            name: 'pkg',
            repository,
            record: Buffer.from('record').toString('base64'),
            headers: { 'x-hex-freshness': 'proof' },
            keys: {
              intermediate: Buffer.from('intermediate').toString('base64'),
              signing: Buffer.from('signing').toString('base64'),
            },
          },
        );
      },
    );

    it.each([
      ['pkg', '/packages/pkg', null, 404, '', null],
      ['pkg', '/packages/pkg', null, 200, ' ', null],
      ['pkg:org', '/repos/org/packages/pkg', 'org', 200, ' PEM ', 'PEM'],
    ] as const)(
      'passes the configured custom registry trust to Hex (%s, %s, %s, %s)',
      async (packageName, path, repository, status, response, publicKey) => {
        httpMock
          .scope(customRegistryUrl)
          .get(path)
          .reply(200, 'record')
          .get('/public_key')
          .reply(status, response);
        vi.mocked(rawExec).mockResolvedValueOnce({ stdout: '[]', stderr: '' });
        const result = await new HexDatasource().getReleases({
          registryUrl: customRegistryUrl,
          packageName,
        });
        expect(result).toBeNull();
        expect(Json.parse(vi.mocked(rawExec).mock.lastCall?.[1].input)).toEqual(
          {
            name: 'pkg',
            repository,
            record: Buffer.from('record').toString('base64'),
            headers: {},
            publicKey,
          },
        );
      },
    );

    it('surfaces the installed Hex version and the upgrade instruction', async () => {
      const message =
        'Hex 2.3.1 is installed; registry lookups require Hex 2.8.0 or later. Run mix local.hex --force in the Renovate worker environment.';
      httpMock
        .scope(customRegistryUrl)
        .get('/packages/pkg')
        .reply(200, 'record')
        .get('/public_key')
        .reply(404);
      vi.mocked(rawExec).mockResolvedValueOnce({
        stdout: `runtime-error: ${message}`,
        stderr: '',
      });
      await expect(
        new HexDatasource().getReleases({
          registryUrl: customRegistryUrl,
          packageName: 'pkg',
        }),
      ).rejects.toThrow(message);
    });

    it('throws for 5xx errors', async () => {
      httpMock
        .scope(customRegistryUrl)
        .get('/packages/some_package')
        .reply(502);

      await expect(
        getPkgReleases({
          datasource,
          packageName: 'some_package',
          registryUrls: [customRegistryUrl],
        }),
      ).rejects.toThrow(EXTERNAL_HOST_ERROR);
    });

    it('throws for 429 errors', async () => {
      httpMock
        .scope(customRegistryUrl)
        .get('/packages/some_package')
        .reply(429);

      await expect(
        getPkgReleases({
          datasource,
          packageName: 'some_package',
          registryUrls: [customRegistryUrl],
        }),
      ).rejects.toThrow(EXTERNAL_HOST_ERROR);
    });

    it('returns null for 404', async () => {
      httpMock
        .scope(customRegistryUrl)
        .get('/packages/some_package')
        .reply(404);

      await expect(
        getPkgReleases({
          datasource,
          packageName: 'some_package',
          registryUrls: [customRegistryUrl],
        }),
      ).resolves.toBeNull();
    });

    it('returns null for network error', async () => {
      httpMock
        .scope(customRegistryUrl)
        .get('/packages/some_package')
        .replyWithError('connection refused');

      await expect(
        getPkgReleases({
          datasource,
          packageName: 'some_package',
          registryUrls: [customRegistryUrl],
        }),
      ).resolves.toBeNull();
    });
  });
});
