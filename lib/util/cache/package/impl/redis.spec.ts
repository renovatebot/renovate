import {
  RESP_TYPES,
  createClient,
  createCluster,
  createSentinel,
} from '@redis/client';
import { DateTime } from 'luxon';
import { logger as _logger } from '~test/util.ts';
import { getConfig as getDefaultConfig } from '../../../../config/defaults.ts';
import { compressToBase64 } from '../../../compress.ts';
import { decodeEntry, encodeEntry } from '../codec.ts';
import { PackageCacheRedis, normalizeRedisUrl } from './redis.ts';

const { logger } = _logger;

vi.mock('@redis/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('@redis/client')>();
  return {
    ...original,
    createClient: vi.fn(),
    createCluster: vi.fn(),
    createSentinel: vi.fn(),
  };
});

describe('util/cache/package/impl/redis', () => {
  describe('normalizeRedisUrl', () => {
    it.each`
      url                                                  | expected
      ${'redis://user:password@localhost:6379'}            | ${'redis://user:password@localhost:6379'}
      ${'rediss://user:password@localhost:6379'}           | ${'rediss://user:password@localhost:6379'}
      ${'redis+cluster://user:password@localhost:6379'}    | ${'redis://user:password@localhost:6379'}
      ${'rediss+cluster://user:password@localhost:6379'}   | ${'rediss://user:password@localhost:6379'}
      ${'redis+sentinel://user:password@localhost:26379'}  | ${'redis://user:password@localhost:26379'}
      ${'rediss+sentinel://user:password@localhost:26379'} | ${'rediss://user:password@localhost:26379'}
    `('rewrites $url to $expected', ({ url, expected }) => {
      expect(normalizeRedisUrl(url)).toBe(expected);
    });
  });

  describe('PackageCacheRedis', () => {
    const clientMock = {
      on: vi.fn(),
      connect: vi.fn(),
      set: vi.fn(),
      del: vi.fn(),
      destroy: vi.fn(),
      withTypeMapping: vi.fn(),
    };
    const binaryClientMock = {
      get: vi.fn(),
    };

    beforeEach(() => {
      clientMock.withTypeMapping.mockReturnValue(binaryClientMock);
      vi.mocked(createClient).mockReturnValue(
        clientMock as unknown as ReturnType<typeof createClient>,
      );
      vi.mocked(createCluster).mockReturnValue(
        clientMock as unknown as ReturnType<typeof createCluster>,
      );
      vi.mocked(createSentinel).mockReturnValue(
        clientMock as unknown as ReturnType<typeof createSentinel>,
      );
    });

    describe('create', () => {
      it('initializes single-node client and connects', async () => {
        await PackageCacheRedis.create('redis://host', undefined);

        expect(createClient).toHaveBeenCalledWith({
          RESP: 2,
          pingInterval: 30000,
          socket: { reconnectStrategy: expect.any(Function) },
          url: 'redis://host',
        });
        expect(clientMock.connect).toHaveBeenCalled();
        expect(clientMock.withTypeMapping).toHaveBeenCalledWith({
          [RESP_TYPES.BLOB_STRING]: Buffer,
        });

        const reconnectStrategy = vi.mocked(createClient).mock.calls[0][0]!
          .socket!.reconnectStrategy as (retries: number) => number;
        expect(reconnectStrategy(1)).toBe(100);
        expect(reconnectStrategy(100)).toBe(3000);
      });

      it('logs connection errors instead of throwing them', async () => {
        await PackageCacheRedis.create('redis://host', undefined);

        expect(clientMock.on).toHaveBeenCalledWith(
          'error',
          expect.any(Function),
        );
        const onError = clientMock.on.mock.calls[0][1] as (err: Error) => void;
        const err = new Error('Socket closed unexpectedly');

        expect(() => onError(err)).not.toThrow();
        expect(logger.once.warn).toHaveBeenCalledWith(
          { err },
          'Redis cache connection error',
        );
        expect(logger.debug).toHaveBeenCalledWith(
          { err },
          'Redis cache connection error',
        );
      });

      it('normalizes string errors emitted by Sentinel', async () => {
        await PackageCacheRedis.create('redis+sentinel://seed', '', {
          redisSentinelName: 'mymaster',
        });
        const onError = clientMock.on.mock.calls[0][1] as (
          err: unknown,
        ) => void;

        onError('Sentinel connection failed');

        expect(logger.once.warn).toHaveBeenCalledWith(
          { err: new Error('Sentinel connection failed') },
          'Redis cache connection error',
        );
      });

      it('initializes single-node client with secure url', async () => {
        await PackageCacheRedis.create('rediss://host', '');

        expect(createClient).toHaveBeenCalledWith(
          expect.objectContaining({ url: 'rediss://host' }),
        );
      });

      it('initializes cluster client', async () => {
        await PackageCacheRedis.create('redis+cluster://host', '');

        expect(createCluster).toHaveBeenCalledWith({
          RESP: 2,
          rootNodes: [
            {
              pingInterval: 30000,
              socket: { reconnectStrategy: expect.any(Function) },
              url: 'redis://host',
            },
          ],
        });
        expect(clientMock.withTypeMapping).toHaveBeenCalledWith({
          [RESP_TYPES.BLOB_STRING]: Buffer,
        });
      });

      it('initializes cluster client with username and password', async () => {
        await PackageCacheRedis.create('redis+cluster://user:pass@host', '');

        expect(createCluster).toHaveBeenCalledWith({
          RESP: 2,
          defaults: { username: 'user', password: 'pass' },
          rootNodes: [
            expect.objectContaining({
              url: 'redis://user:pass@host',
            }),
          ],
        });
      });

      it('initializes cluster client with username only', async () => {
        await PackageCacheRedis.create('redis+cluster://user@host', '');

        expect(createCluster).toHaveBeenCalledWith({
          RESP: 2,
          defaults: { username: 'user' },
          rootNodes: [
            expect.objectContaining({
              url: 'redis://user@host',
            }),
          ],
        });
      });

      it('initializes cluster client with password only', async () => {
        await PackageCacheRedis.create('redis+cluster://:pass@host', '');

        expect(createCluster).toHaveBeenCalledWith({
          RESP: 2,
          defaults: { password: 'pass' },
          rootNodes: [
            expect.objectContaining({
              url: 'redis://:pass@host',
            }),
          ],
        });
      });
    });

    describe('sentinel', () => {
      it.each`
        url                        | name          | factory           | expected
        ${'redis://host'}          | ${null}       | ${createClient}   | ${{ url: 'redis://host' }}
        ${'redis+cluster://host'}  | ${null}       | ${createCluster}  | ${{ RESP: 2 }}
        ${'redis+sentinel://seed'} | ${'mymaster'} | ${createSentinel} | ${{ sentinelClientOptions: { username: null, password: null, socket: { tls: false } } }}
      `(
        'initializes $url with the real global defaults',
        async ({ url, name, factory, expected }) => {
          const defaults = getDefaultConfig();

          await PackageCacheRedis.create(url, '', {
            redisSentinelName: name,
            redisSentinelNodes: defaults.redisSentinelNodes,
            redisSentinelUsername: defaults.redisSentinelUsername,
            redisSentinelPassword: defaults.redisSentinelPassword,
            redisSentinelTls: defaults.redisSentinelTls,
          });

          expect(factory).toHaveBeenCalledOnce();
          expect(factory).toHaveBeenCalledWith(
            expect.objectContaining(expected),
          );
        },
      );

      it('initializes a primary-only Sentinel client', async () => {
        await PackageCacheRedis.create('redis+sentinel://seed', 'p:', {
          redisSentinelName: 'mymaster',
        });

        expect(createSentinel).toHaveBeenCalledWith({
          RESP: 2,
          name: 'mymaster',
          sentinelRootNodes: [{ host: 'seed', port: 26379 }],
          nodeClientOptions: {
            username: undefined,
            password: undefined,
            database: 0,
            pingInterval: 30000,
            socket: { tls: false, reconnectStrategy: expect.any(Function) },
          },
          sentinelClientOptions: {
            username: undefined,
            password: undefined,
            socket: { tls: false },
          },
          replicaPoolSize: 0,
          scanInterval: 10000,
          passthroughClientErrorEvents: true,
        });
        expect(createClient).not.toHaveBeenCalled();
        expect(createCluster).not.toHaveBeenCalled();
        expect(clientMock.connect).toHaveBeenCalledOnce();
        expect(clientMock.on).toHaveBeenCalledWith(
          'error',
          expect.any(Function),
        );
        expect(clientMock.withTypeMapping).toHaveBeenCalledWith({
          [RESP_TYPES.BLOB_STRING]: Buffer,
        });
      });

      it('passes separate credentials, database and additional seeds', async () => {
        await PackageCacheRedis.create(
          'redis+sentinel://cache%40user:cache%3Apass@seed:26380/2',
          '',
          {
            redisSentinelName: 'mymaster',
            redisSentinelNodes: ['other:26381', '[::1]:26382', 'last'],
            redisSentinelUsername: 'sentinel-user',
            redisSentinelPassword: 'sentinel-pass',
          },
        );

        expect(createSentinel).toHaveBeenCalledWith(
          expect.objectContaining({
            sentinelRootNodes: [
              { host: 'seed', port: 26380 },
              { host: 'other', port: 26381 },
              { host: '::1', port: 26382 },
              { host: 'last', port: 26379 },
            ],
            nodeClientOptions: expect.objectContaining({
              username: 'cache@user',
              password: 'cache:pass',
              database: 2,
            }),
            sentinelClientOptions: {
              username: 'sentinel-user',
              password: 'sentinel-pass',
              socket: { tls: false },
            },
          }),
        );
      });

      it('does not pass Redis credentials to Sentinel', async () => {
        await PackageCacheRedis.create(
          'redis+sentinel://:cache-pass@seed',
          '',
          {
            redisSentinelName: 'mymaster',
          },
        );

        expect(createSentinel).toHaveBeenCalledWith(
          expect.objectContaining({
            nodeClientOptions: expect.objectContaining({
              password: 'cache-pass',
            }),
            sentinelClientOptions: {
              username: undefined,
              password: undefined,
              socket: { tls: false },
            },
          }),
        );
      });

      it.each`
        url                         | override     | redisTls | sentinelTls
        ${'redis+sentinel://seed'}  | ${undefined} | ${false} | ${false}
        ${'rediss+sentinel://seed'} | ${undefined} | ${true}  | ${true}
        ${'redis+sentinel://seed'}  | ${true}      | ${false} | ${true}
        ${'rediss+sentinel://seed'} | ${false}     | ${true}  | ${false}
      `(
        'configures TLS for $url with override $override',
        async ({ url, override, redisTls, sentinelTls }) => {
          await PackageCacheRedis.create(url, '', {
            redisSentinelName: 'mymaster',
            redisSentinelTls: override,
          });

          expect(createSentinel).toHaveBeenCalledWith(
            expect.objectContaining({
              nodeClientOptions: expect.objectContaining({
                socket: {
                  tls: redisTls,
                  reconnectStrategy: expect.any(Function),
                },
              }),
              sentinelClientOptions: expect.objectContaining({
                socket: { tls: sentinelTls },
              }),
            }),
          );
        },
      );

      it.each`
        name
        ${undefined}
        ${''}
        ${'   '}
      `('requires a monitored name: $name', async ({ name }) => {
        await expect(
          PackageCacheRedis.create('redis+sentinel://seed', '', {
            redisSentinelName: name,
          }),
        ).rejects.toThrow('redisSentinelName is required for Redis Sentinel');

        expect(createSentinel).not.toHaveBeenCalled();
      });

      it.each`
        address
        ${''}
        ${'seed:0'}
        ${'seed:65536'}
        ${'seed:invalid'}
        ${'user:secret@seed:26379'}
        ${'redis://seed:26379'}
        ${'seed:26379/0'}
        ${'seed:26379?query=1'}
        ${'seed:26379#fragment'}
      `('rejects invalid additional seed: $address', async ({ address }) => {
        await expect(
          PackageCacheRedis.create('redis+sentinel://seed', '', {
            redisSentinelName: 'mymaster',
            redisSentinelNodes: [address],
          }),
        ).rejects.toThrow('Sentinel');

        expect(createSentinel).not.toHaveBeenCalled();
      });

      it.each`
        url
        ${'redis+sentinel:///0'}
        ${'redis+sentinel://seed:0'}
        ${'redis+sentinel://seed/not-a-number'}
        ${'redis+sentinel://seed/-1'}
        ${'redis+sentinel://seed/1.5'}
        ${'redis+sentinel://seed/9007199254740992'}
        ${'redis+sentinel://seed?query=1'}
        ${'redis+sentinel://seed#fragment'}
        ${'redis+sentinel://user:%FF@seed'}
      `('rejects invalid Sentinel URL: $url', async ({ url }) => {
        await expect(
          PackageCacheRedis.create(url, '', { redisSentinelName: 'mymaster' }),
        ).rejects.toThrow('Redis Sentinel');

        expect(createSentinel).not.toHaveBeenCalled();
      });

      it.each`
        config
        ${{ redisSentinelName: 'mymaster' }}
        ${{ redisSentinelNodes: [] }}
        ${{ redisSentinelUsername: 'sentinel-user' }}
        ${{ redisSentinelPassword: 'sentinel-pass' }}
        ${{ redisSentinelTls: false }}
      `(
        'rejects Sentinel options outside Sentinel mode: $config',
        async ({ config }) => {
          for (const url of ['redis://host', 'redis+cluster://host']) {
            await expect(
              PackageCacheRedis.create(url, '', config),
            ).rejects.toThrow(
              'Redis Sentinel options require a redis+sentinel:// or rediss+sentinel:// redisUrl',
            );
          }

          expect(createClient).not.toHaveBeenCalled();
          expect(createCluster).not.toHaveBeenCalled();
          expect(createSentinel).not.toHaveBeenCalled();
        },
      );

      it('round-trips a binary payload with native TTL and prefix', async () => {
        const cache = await PackageCacheRedis.create(
          'redis+sentinel://seed',
          'p:',
          {
            redisSentinelName: 'mymaster',
          },
        );
        const value = { foo: 'bar' };

        await cache.set('_test-namespace', 'key', value, 10);
        const [, payload] = clientMock.set.mock.calls[0];
        binaryClientMock.get.mockResolvedValueOnce(payload);

        await expect(cache.get('_test-namespace', 'key')).resolves.toEqual(
          value,
        );
        expect(clientMock.set).toHaveBeenCalledWith(
          'p:_test-namespace-key',
          expect.any(Buffer),
          { EX: 600 },
        );
      });
    });

    describe('get', () => {
      // TODO: Delete this legacy JSON-wrapper read case once legacy.ts is
      // removed.
      it('returns value from legacy JSON-wrapper payload', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };
        const payloadValue = await compressToBase64(JSON.stringify(value));

        const payload = JSON.stringify({
          value: payloadValue,
          expiry: DateTime.local().plus({ minutes: 5 }),
        });
        binaryClientMock.get.mockResolvedValueOnce(Buffer.from(payload));

        await expect(cache.get('_test-namespace', 'key')).resolves.toEqual(
          value,
        );
        // Redis cleanup uses native TTL, so it must not rewrite on read.
        expect(clientMock.set).not.toHaveBeenCalled();
      });

      it('returns value from envelope payload', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };

        binaryClientMock.get.mockResolvedValueOnce(
          await encodeEntry(value, DateTime.local()),
        );

        await expect(cache.get('_test-namespace', 'key')).resolves.toEqual(
          value,
        );
      });

      // TODO: Delete this legacy JSON-wrapper expiry case once legacy.ts is
      // removed.
      it('removes expired legacy JSON-wrapper entry', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };
        const payloadValue = await compressToBase64(JSON.stringify(value));

        const payload = JSON.stringify({
          value: payloadValue,
          expiry: DateTime.local().minus({ minutes: 1 }),
        });
        binaryClientMock.get.mockResolvedValueOnce(Buffer.from(payload));

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
        expect(clientMock.del).toHaveBeenCalledWith('p:_test-namespace-key');
      });

      // TODO: Delete this legacy JSON-wrapper malformed-entry case once
      // legacy.ts is removed.
      it('returns undefined for legacy JSON-wrapper payload with missing expiry', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };
        const payloadValue = await compressToBase64(JSON.stringify(value));

        const payload = JSON.stringify({ value: payloadValue });
        binaryClientMock.get.mockResolvedValueOnce(Buffer.from(payload));

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
        expect(clientMock.del).toHaveBeenCalledWith('p:_test-namespace-key');
      });

      // TODO: Delete this legacy JSON-wrapper malformed-entry case once
      // legacy.ts is removed.
      it('returns undefined for legacy JSON-wrapper payload with invalid expiry', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };
        const payloadValue = await compressToBase64(JSON.stringify(value));

        const payload = JSON.stringify({
          value: payloadValue,
          expiry: 'not-a-date',
        });
        binaryClientMock.get.mockResolvedValueOnce(Buffer.from(payload));

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
        expect(clientMock.del).toHaveBeenCalledWith('p:_test-namespace-key');
      });

      it('removes invalid entries', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');

        binaryClientMock.get.mockResolvedValueOnce(Buffer.from('garbage'));

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
        expect(logger.once.debug).toHaveBeenCalledWith(
          { err: expect.any(Error) },
          'Error while reading package cache value',
        );
        expect(clientMock.del).toHaveBeenCalledWith('p:_test-namespace-key');
      });

      it('returns undefined when invalid entry removal fails', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');

        binaryClientMock.get.mockResolvedValueOnce(Buffer.from('garbage'));
        clientMock.del.mockRejectedValueOnce(new Error('delete failed'));

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
        expect(logger.once.debug).toHaveBeenCalledWith(
          { err: expect.any(Error) },
          'Error while removing package cache value',
        );
      });

      it('returns undefined on cache miss', async () => {
        const cache = await PackageCacheRedis.create('redis://host', '');

        binaryClientMock.get.mockResolvedValueOnce(null);

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
      });

      it('returns undefined on error', async () => {
        const cache = await PackageCacheRedis.create('redis://host', '');

        binaryClientMock.get.mockRejectedValueOnce(
          new Error('connection lost'),
        );

        await expect(
          cache.get('_test-namespace', 'key'),
        ).resolves.toBeUndefined();
      });
    });

    describe('set', () => {
      it('stores envelope payload with native TTL', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };

        await cache.set('_test-namespace', 'key', value, 10);

        const [, rawPayload] = vi.mocked(clientMock.set).mock.calls[0];
        const decoded = await decodeEntry(rawPayload as Buffer);

        expect(clientMock.set).toHaveBeenCalledWith(
          'p:_test-namespace-key',
          expect.any(Buffer),
          { EX: 600 },
        );
        expect(decoded.value).toEqual(value);
      });

      it('round-trips the written envelope payload', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');
        const value = { foo: 'bar' };

        await cache.set('_test-namespace', 'key', value, 10);

        const [, rawPayload] = vi.mocked(clientMock.set).mock.calls[0];
        binaryClientMock.get.mockResolvedValueOnce(rawPayload);

        await expect(cache.get('_test-namespace', 'key')).resolves.toEqual(
          value,
        );
      });

      it('deletes entry with non-positive TTL', async () => {
        const cache = await PackageCacheRedis.create('redis://host', 'p:');

        await cache.set('_test-namespace', 'key', { foo: 'bar' }, -1);

        expect(clientMock.del).toHaveBeenCalledWith('p:_test-namespace-key');
        expect(clientMock.set).not.toHaveBeenCalled();
      });

      it('handles set error gracefully', async () => {
        const cache = await PackageCacheRedis.create('redis://host', '');

        clientMock.set.mockRejectedValueOnce(new Error('write error'));

        await expect(
          cache.set('_test-namespace', 'key', 'val', 5),
        ).resolves.not.toThrow();
        expect(logger.once.warn).toHaveBeenCalledWith(
          { err: expect.any(Error) },
          'Error while setting package cache value',
        );
      });
    });

    describe('destroy', () => {
      it('destroys the client', async () => {
        const cache = await PackageCacheRedis.create('redis://host', '');

        await cache.destroy();

        expect(clientMock.destroy).toHaveBeenCalled();
      });

      it('handles destroy error gracefully', async () => {
        const cache = await PackageCacheRedis.create('redis://host', '');

        clientMock.destroy.mockImplementation(() => {
          throw new Error('destroy failed');
        });

        await expect(cache.destroy()).resolves.toBeUndefined();
      });

      it('awaits Sentinel shutdown', async () => {
        const cache = await PackageCacheRedis.create(
          'redis+sentinel://seed',
          '',
          {
            redisSentinelName: 'mymaster',
          },
        );
        let finish!: () => void;
        clientMock.destroy.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
        );
        const state = { done: false };

        const destroying = cache.destroy().then(() => {
          state.done = true;
        });
        await Promise.resolve();
        expect(state.done).toBeFalse();
        finish();
        await destroying;

        expect(state.done).toBeTrue();
      });

      it('handles asynchronous shutdown failures', async () => {
        const cache = await PackageCacheRedis.create(
          'redis+sentinel://seed',
          '',
          {
            redisSentinelName: 'mymaster',
          },
        );
        const err = new Error('shutdown failed');
        clientMock.destroy.mockRejectedValueOnce(err);

        await expect(cache.destroy()).resolves.toBeUndefined();

        expect(logger.warn).toHaveBeenCalledWith(
          { err },
          'Redis cache destroy failed',
        );
      });
    });

    describe('connection failures', () => {
      it.each`
        url                        | config
        ${'redis://host'}          | ${{}}
        ${'redis+cluster://host'}  | ${{}}
        ${'redis+sentinel://seed'} | ${{ redisSentinelName: 'mymaster' }}
      `('cleans up failed connections for $url', async ({ url, config }) => {
        const err = new Error('connection failed');
        clientMock.connect.mockRejectedValueOnce(err);

        await expect(PackageCacheRedis.create(url, '', config)).rejects.toThrow(
          err,
        );

        expect(clientMock.destroy).toHaveBeenCalledOnce();
      });
    });
  });
});
