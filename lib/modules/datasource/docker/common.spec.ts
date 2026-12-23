import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { logger, partial } from '~test/util.ts';
import { PAGE_NOT_FOUND_ERROR } from '../../../constants/error-messages.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { Http } from '../../../util/http/index.ts';
import {
  dockerDatasourceId,
  findHelmSourceUrl,
  findLatestStable,
  getAuthHeaders,
  getRegistryAuth,
  getRegistryRepository,
} from './common.ts';
import type { OciHelmConfig } from './schema.ts';

const http = new Http(dockerDatasourceId);

describe('modules/datasource/docker/common', () => {
  describe('getRegistryRepository', () => {
    it('handles local registries', () => {
      const res = getRegistryRepository(
        'registry:5000/org/package',
        'https://index.docker.io',
      );
      expect(res).toStrictEqual({
        dockerRepository: 'org/package',
        registryHost: 'https://registry:5000',
      });
    });

    it('supports registryUrls', () => {
      const res = getRegistryRepository(
        'my.local.registry/prefix/image',
        'https://my.local.registry/prefix',
      );
      expect(res).toStrictEqual({
        dockerRepository: 'prefix/image',
        registryHost: 'https://my.local.registry',
      });
    });

    it('supports http registryUrls', () => {
      const res = getRegistryRepository(
        'my.local.registry/prefix/image',
        'http://my.local.registry/prefix',
      );
      expect(res).toStrictEqual({
        dockerRepository: 'prefix/image',
        registryHost: 'http://my.local.registry',
      });
    });

    it('supports schemeless registryUrls', () => {
      const res = getRegistryRepository(
        'my.local.registry/prefix/image',
        'my.local.registry/prefix',
      );
      expect(res).toStrictEqual({
        dockerRepository: 'prefix/image',
        registryHost: 'https://my.local.registry',
      });
    });

    it('supports insecure registryUrls', () => {
      hostRules.add({ insecureRegistry: true });
      const res = getRegistryRepository(
        'prefix/image',
        'my.local.registry/prefix',
      );
      expect(res).toStrictEqual({
        dockerRepository: 'prefix/prefix/image',
        registryHost: 'http://my.local.registry',
      });
    });

    it.each([
      {
        name: 'strimzi-kafka-operator',
        url: 'https://quay.io/strimzi-helm/',
        res: {
          dockerRepository: 'strimzi-helm/strimzi-kafka-operator',
          registryHost: 'https://quay.io',
        },
      },
      {
        name: 'strimzi-kafka-operator',
        url: 'https://docker.io/strimzi-helm/',
        res: {
          dockerRepository: 'strimzi-helm/strimzi-kafka-operator',
          registryHost: 'https://index.docker.io',
        },
      },
      {
        name: 'nginx',
        url: 'https://docker.io',
        res: {
          dockerRepository: 'library/nginx',
          registryHost: 'https://index.docker.io',
        },
      },
      {
        name: 'registry-1.docker.io/bitnamicharts/cert-manager',
        url: 'https://index.docker.io',
        res: {
          dockerRepository: 'bitnamicharts/cert-manager',
          registryHost: 'https://index.docker.io',
        },
      },
    ])('($name, $url)', ({ name, url, res }) => {
      expect(getRegistryRepository(name, url)).toStrictEqual(res);
    });

    it('returns raw registryHost and dockerRepository when fullUrl is invalid', () => {
      // 'https://[/prefix' is a syntactically invalid URL (unclosed bracket)
      const res = getRegistryRepository('[/prefix/image', 'https://[/prefix');
      expect(res).toStrictEqual({
        registryHost: 'https://[/prefix',
        dockerRepository: 'image',
      });
    });
  });

  describe('getAuthHeaders', () => {
    beforeEach(() => {
      hostRules.add({
        username: 'some-username',
        password: 'some-password',
      });
    });

    it('throw page not found exception', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/repo/tags/list?n=1000')
        .reply(404, {});

      await expect(
        getAuthHeaders(
          http,
          'https://my.local.registry',
          'repo',
          'https://my.local.registry/v2/repo/tags/list?n=1000',
        ),
      ).rejects.toThrow(PAGE_NOT_FOUND_ERROR);
    });

    it('falls back to base /v2/ auth probe when tags URL returns 405 ECR maxResults error', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/repo/tags/list?n=10000')
        .reply(
          405,
          {
            errors: [
              {
                code: 'UNSUPPORTED',
                message:
                  "Invalid parameter at 'maxResults' failed to satisfy constraint: 'Member must have value less than or equal to 1000'",
              },
            ],
          },
          { 'docker-distribution-api-version': 'registry/2.0' },
        )
        .get('/v2/')
        .reply(200, '');

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'repo',
        'https://my.local.registry/v2/repo/tags/list?n=10000',
      );

      expect(headers).toEqual({});
    });

    it('falls back to base /v2/ auth probe and negotiates token when 405 ECR maxResults error is received', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/repo/tags/list?n=10000')
        .reply(
          405,
          {
            errors: [
              {
                code: 'UNSUPPORTED',
                message:
                  "Invalid parameter at 'maxResults' failed to satisfy constraint: 'Member must have value less than or equal to 1000'",
              },
            ],
          },
          { 'docker-distribution-api-version': 'registry/2.0' },
        )
        .get('/v2/', undefined, { badheaders: ['authorization'] })
        .reply(401, '', {
          'www-authenticate':
            'Bearer realm="https://my.local.registry/oauth2/token",service="my.local.registry"',
        })
        .get(
          '/oauth2/token?service=my.local.registry&scope=repository:repo:pull',
        )
        .reply(200, { token: 'abc' });

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'repo',
        'https://my.local.registry/v2/repo/tags/list?n=10000',
      );

      expect(headers).toEqual({ authorization: 'Bearer abc' });
    });

    it('returns "authType token" if both provided', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/', undefined, { badheaders: ['authorization'] })
        .reply(401, '', { 'www-authenticate': 'Authenticate you must' });
      hostRules.clear();
      hostRules.add({
        authType: 'some-authType',
        token: 'some-token',
      });

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'https://my.local.registry/prefix',
      );

      // do not inline, otherwise we get false positive from codeql
      expect(headers).toMatchInlineSnapshot(`
        {
          "authorization": "some-authType some-token",
        }
      `);
    });

    it('returns "Bearer token" if only token provided', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/', undefined, { badheaders: ['authorization'] })
        .reply(401, '', { 'www-authenticate': 'Authenticate you must' });
      hostRules.clear();
      hostRules.add({
        token: 'some-token',
      });

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'https://my.local.registry/prefix',
      );

      // do not inline, otherwise we get false positive from codeql
      expect(headers).toMatchInlineSnapshot(`
        {
          "authorization": "Bearer some-token",
        }
      `);
    });

    it('fails', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/', undefined, { badheaders: ['authorization'] })
        .reply(401, '', { 'www-authenticate': 'Authenticate you must' });
      httpMock.clear(false);

      httpMock
        .scope('https://my.local.registry')
        .get('/v2/', undefined, { badheaders: ['authorization'] })
        .reply(401, '', {});

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'https://my.local.registry/prefix',
      );

      expect(headers).toBeUndefined();
    });

    it('use resources URL and resolve scope in www-authenticate header', async () => {
      httpMock
        .scope('https://my.local.registry')
        .get('/v2/my/node/resource')
        .reply(401, '', {
          'www-authenticate':
            'Bearer realm="https://my.local.registry/oauth2/token",service="my.local.registry",scope="repository:my/node:whatever"',
        })
        .get(
          '/oauth2/token?service=my.local.registry&scope=repository:my/node:whatever',
        )
        .reply(200, { token: 'some-token' });

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'my/node/prefix',
        'https://my.local.registry/v2/my/node/resource',
      );

      // do not inline, otherwise we get false positive from codeql
      expect(headers).toMatchInlineSnapshot(`
        {
          "authorization": "Bearer some-token",
        }
      `);
    });

    it('supports multiple challenges in www-authenticate header', async () => {
      httpMock
        .scope('https://codeberg.org')
        .get('/v2/')
        .reply(401, '', {
          'www-authenticate':
            'Bearer realm="https://codeberg.org/v2/token",service="container_registry",scope="*",Basic realm="https://codeberg.org/v2",service="container_registry",scope="*"',
        })
        .get(
          '/v2/token?service=container_registry&scope=repository:my/node/prefix:pull',
        )
        .reply(200, { token: 'abc' });

      const headers = await getAuthHeaders(
        http,
        'https://codeberg.org',
        'my/node/prefix',
      );

      // do not inline, otherwise we get false positive from codeql
      expect(headers).toMatchInlineSnapshot(`
        {
          "authorization": "Bearer abc",
        }
      `);
    });

    describe('registry token cache', () => {
      const registryHost = 'https://my.local.registry';
      const challenge = {
        'www-authenticate':
          'Bearer realm="https://my.local.registry/oauth2/token",service="my.local.registry"',
      };
      const tokenPath =
        '/oauth2/token?service=my.local.registry&scope=repository:repo:pull';

      beforeEach(() => {
        memCache.init();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      });

      afterEach(() => {
        vi.useRealTimers();
        memCache.reset();
      });

      it('reuses a token until it is due for refresh', async () => {
        httpMock
          .scope(registryHost)
          .get('/v2/')
          .times(2)
          .reply(401, '', challenge)
          .get(tokenPath)
          .reply(200, { token: 'first', expires_in: 300 });

        const first = await getAuthHeaders(http, registryHost, 'repo');
        vi.setSystemTime(new Date('2026-01-01T00:04:29Z'));
        const second = await getAuthHeaders(http, registryHost, 'repo');

        expect(first).toEqual({ authorization: 'Bearer first' });
        expect(second).toEqual({ authorization: 'Bearer first' });
      });

      it.each`
        expiresIn    | elapsed
        ${300}       | ${'00:04:30'}
        ${undefined} | ${'00:00:30'}
      `(
        'fetches a new token $elapsed after one with expires_in $expiresIn',
        async ({
          expiresIn,
          elapsed,
        }: {
          expiresIn: number | undefined;
          elapsed: string;
        }) => {
          httpMock
            .scope(registryHost)
            .get('/v2/')
            .times(2)
            .reply(401, '', challenge)
            .get(tokenPath)
            .reply(200, { token: 'first', expires_in: expiresIn })
            .get(tokenPath)
            .reply(200, { token: 'second', expires_in: 300 });

          await getAuthHeaders(http, registryHost, 'repo');
          vi.setSystemTime(new Date(`2026-01-01T${elapsed}Z`));
          const headers = await getAuthHeaders(http, registryHost, 'repo');

          expect(headers).toEqual({ authorization: 'Bearer second' });
        },
      );

      it('shares one token request between concurrent lookups', async () => {
        httpMock
          .scope(registryHost)
          .get('/v2/')
          .reply(401, '', challenge)
          .get(tokenPath)
          .reply(200, { token: 'first', expires_in: 300 });

        const headers = await Promise.all([
          getAuthHeaders(http, registryHost, 'repo'),
          getAuthHeaders(http, registryHost, 'repo'),
        ]);

        expect(headers).toEqual([
          { authorization: 'Bearer first' },
          { authorization: 'Bearer first' },
        ]);
      });

      it('shares one refresh between concurrent lookups of an expired token', async () => {
        // Only the token requests are counted: a second refresh would find no mock.
        httpMock
          .scope(registryHost)
          .get('/v2/')
          .reply(401, '', challenge)
          .persist();
        httpMock
          .scope(registryHost)
          .get(tokenPath)
          .reply(200, { token: 'first', expires_in: 300 })
          .get(tokenPath)
          .reply(200, { token: 'second', expires_in: 300 });

        await getAuthHeaders(http, registryHost, 'repo');
        vi.setSystemTime(new Date('2026-01-01T00:04:30Z'));
        const headers = await Promise.all([
          getAuthHeaders(http, registryHost, 'repo'),
          getAuthHeaders(http, registryHost, 'repo'),
          getAuthHeaders(http, registryHost, 'repo'),
        ]);

        expect(headers).toEqual([
          { authorization: 'Bearer second' },
          { authorization: 'Bearer second' },
          { authorization: 'Bearer second' },
        ]);
      });

      it('fetches a new token after a failed token request', async () => {
        httpMock
          .scope(registryHost)
          .get('/v2/')
          .times(2)
          .reply(401, '', challenge)
          .get(tokenPath)
          .reply(401)
          .get(tokenPath)
          .reply(200, { token: 'second', expires_in: 300 });

        const first = await getAuthHeaders(http, registryHost, 'repo');
        const second = await getAuthHeaders(http, registryHost, 'repo');

        expect(first).toBeUndefined();
        expect(second).toEqual({ authorization: 'Bearer second' });
      });

      describe('when the registry rejects a request', () => {
        const manifestPath = '/v2/repo/manifests/1';
        const invalidToken = {
          'www-authenticate': `${challenge['www-authenticate']},error="invalid_token"`,
        };

        async function getManifest(): Promise<string> {
          const auth = await getRegistryAuth(http, registryHost, 'repo');
          const res = await auth!.request((headers) =>
            http.getText(`${registryHost}${manifestPath}`, {
              headers,
              noAuth: true,
            }),
          );
          return res.body;
        }

        it('retries with a new token and keeps it for later requests', async () => {
          httpMock
            .scope(registryHost)
            .get('/v2/')
            .times(2)
            .reply(401, '', challenge)
            .get(tokenPath)
            .reply(200, { token: 'first', expires_in: 300 })
            .get(tokenPath)
            .reply(200, { token: 'second', expires_in: 300 })
            .get(manifestPath)
            .matchHeader('authorization', 'Bearer first')
            .reply(401, '', invalidToken)
            .get(manifestPath)
            .matchHeader('authorization', 'Bearer second')
            .reply(200, 'manifest')
            .get('/v2/repo/manifests/2')
            .matchHeader('authorization', 'Bearer second')
            .reply(200, 'other manifest');

          const auth = await getRegistryAuth(http, registryHost, 'repo');
          const bodies: string[] = [];
          for (const tag of ['1', '2']) {
            const res = await auth!.request((headers) =>
              http.getText(`${registryHost}/v2/repo/manifests/${tag}`, {
                headers,
                noAuth: true,
              }),
            );
            bodies.push(res.body);
          }

          expect(bodies).toEqual(['manifest', 'other manifest']);
        });

        it('shares one new token between concurrent rejected requests', async () => {
          // Only the token requests are counted: a third one would find no mock.
          httpMock
            .scope(registryHost)
            .get('/v2/')
            .reply(401, '', challenge)
            .persist();
          httpMock
            .scope(registryHost)
            .get(tokenPath)
            .reply(200, { token: 'first', expires_in: 300 })
            .get(tokenPath)
            .reply(200, { token: 'second', expires_in: 300 })
            .get(manifestPath)
            .matchHeader('authorization', 'Bearer first')
            .reply(401, '', invalidToken)
            .get(manifestPath)
            .matchHeader('authorization', 'Bearer second')
            .reply(200, 'manifest');

          const bodies = await Promise.all([
            getManifest(),
            getManifest(),
            getManifest(),
          ]);

          expect(bodies).toEqual(['manifest', 'manifest', 'manifest']);
        });

        it.each`
          error
          ${',error="insufficient_scope"'}
          ${''}
        `(
          'does not retry a 401 with challenge suffix "$error"',
          async ({ error }: { error: string }) => {
            httpMock
              .scope(registryHost)
              .get('/v2/')
              .reply(401, '', challenge)
              .get(tokenPath)
              .reply(200, { token: 'first', expires_in: 300 })
              .get(manifestPath)
              .reply(401, '', {
                'www-authenticate': `${challenge['www-authenticate']}${error}`,
              });

            await expect(getManifest()).rejects.toMatchObject({
              response: { statusCode: 401 },
            });
          },
        );

        it('does not retry other errors', async () => {
          httpMock
            .scope(registryHost)
            .get('/v2/')
            .reply(401, '', challenge)
            .get(tokenPath)
            .reply(200, { token: 'first', expires_in: 300 })
            .get(manifestPath)
            .reply(404);

          await expect(getManifest()).rejects.toMatchObject({
            response: { statusCode: 404 },
          });
        });

        it.each`
          renewal                     | status | body
          ${'fails'}                  | ${401} | ${{}}
          ${'returns the same token'} | ${200} | ${{ token: 'first', expires_in: 300 }}
        `(
          'throws the original error if the token renewal $renewal',
          async ({ status, body }: { status: number; body: object }) => {
            httpMock
              .scope(registryHost)
              .get('/v2/')
              .times(2)
              .reply(401, '', challenge)
              .get(tokenPath)
              .reply(200, { token: 'first', expires_in: 300 })
              .get(tokenPath)
              .reply(status, body)
              .get(manifestPath)
              .reply(401, '', invalidToken);

            await expect(getManifest()).rejects.toMatchObject({
              response: { statusCode: 401 },
            });
          },
        );

        it('gives up when the new token is rejected too', async () => {
          httpMock
            .scope(registryHost)
            .get('/v2/')
            .times(2)
            .reply(401, '', challenge)
            .get(tokenPath)
            .reply(200, { token: 'first', expires_in: 300 })
            .get(tokenPath)
            .reply(200, { token: 'second', expires_in: 300 })
            .get(manifestPath)
            .times(2)
            .reply(401, '', invalidToken);

          await expect(getManifest()).rejects.toMatchObject({
            response: { statusCode: 401 },
          });
        });
      });
    });

    it.each([429, 503])(
      'throws ExternalHostError when the auth probe returns %i',
      async (status) => {
        httpMock
          .scope('https://my.local.registry')
          .get('/v2/')
          .reply(status, '')
          .persist();

        await expect(
          getAuthHeaders(http, 'https://my.local.registry', 'repo'),
        ).rejects.toThrow(ExternalHostError);
      },
    );

    it('returns undefined and logs the status code when the auth probe response is invalid', async () => {
      httpMock.scope('https://my.local.registry').get('/v2/').reply(403, '');

      const headers = await getAuthHeaders(
        http,
        'https://my.local.registry',
        'repo',
      );

      expect(headers).toBeUndefined();
      expect(logger.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 403 }),
        'Invalid registry response',
      );
    });
  });

  it('findLatestStable works', () => {
    expect(findLatestStable([])).toBeNull();
  });

  it('findHelmSourceUrl works', () => {
    expect(
      findHelmSourceUrl(
        partial<OciHelmConfig>({
          home: 'https://github.com/bitnami/charts/tree/main/bitnami/harbor',
        }),
      ),
    ).toBe('https://github.com/bitnami/charts/tree/main/bitnami/harbor');

    expect(findHelmSourceUrl(partial<OciHelmConfig>({}))).toBeNull();

    expect(
      findHelmSourceUrl(
        partial<OciHelmConfig>({
          sources: [
            'https://github.com/bitnami/charts/tree/main/bitnami/harbor',
          ],
        }),
      ),
    ).toBe('https://github.com/bitnami/charts/tree/main/bitnami/harbor');

    expect(
      findHelmSourceUrl(
        partial<OciHelmConfig>({
          sources: ['https://some.test'],
        }),
      ),
    ).toBe('https://some.test');
  });
});
