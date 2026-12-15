import type {
  RedisClientType,
  RedisClusterOptions,
  RedisClusterType,
  RedisFunctions,
  RedisModules,
  RedisScripts,
  RedisSentinelType,
  TypeMapping,
} from '@redis/client';
import {
  RedisClient as NodeRedisClient,
  RESP_TYPES,
  createClient,
  createCluster,
  createSentinel,
} from '@redis/client';
import type { AllConfig } from '../../../../config/types.ts';
import { logger } from '../../../../logger/index.ts';
import { coerceArray, isNotNullOrUndefined } from '../../../array.ts';
import { regEx } from '../../../regex.ts';
import { parseUrl } from '../../../url.ts';
import type { PackageCacheNamespace } from '../types.ts';
import { PackageCacheBase } from './base.ts';

export function normalizeRedisUrl(url: string): string {
  return url.replace(
    regEx(/^(?<scheme>rediss?)\+(?:cluster|sentinel):\/\//),
    '$<scheme>://',
  );
}

// TODO: switch to RESP 3 (the @redis/client v6 default) in the next major
// release, as it requires Redis server 6.0 or newer.
const RESP = 2;

type RedisClient =
  | RedisClientType<
      RedisModules,
      RedisFunctions,
      RedisScripts,
      typeof RESP,
      TypeMapping
    >
  | RedisClusterType<
      RedisModules,
      RedisFunctions,
      RedisScripts,
      typeof RESP,
      TypeMapping
    >
  | RedisSentinelType<
      RedisModules,
      RedisFunctions,
      RedisScripts,
      typeof RESP,
      TypeMapping
    >;

interface RedisBinaryClient {
  get(key: string): Promise<Buffer | null>;
}

function getSentinelNode(url: URL): { host: string; port: number } {
  const host = url.hostname.startsWith('[')
    ? url.hostname.slice(1, -1)
    : url.hostname;
  const port = url.port ? parseInt(url.port, 10) : 26379;
  if (!host || port === 0) {
    throw new Error('Invalid Redis Sentinel address');
  }
  return { host, port };
}

function parseSentinelNode(address: string): { host: string; port: number } {
  const url = parseUrl(`redis://${address}`);
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname ||
    url.search ||
    url.hash
  ) {
    throw new Error('redisSentinelNodes must contain host:port addresses');
  }
  return getSentinelNode(url);
}

export class PackageCacheRedis extends PackageCacheBase {
  static async create(
    url: string,
    prefix: string | undefined,
    sentinelConfig: Pick<
      AllConfig,
      | 'redisSentinelName'
      | 'redisSentinelNodes'
      | 'redisSentinelPassword'
      | 'redisSentinelTls'
      | 'redisSentinelUsername'
    > = {},
  ): Promise<PackageCacheRedis> {
    const rprefix = prefix ?? '';
    logger.debug('Redis cache init');

    const rewrittenUrl = normalizeRedisUrl(url);
    const protocol = parseUrl(url)?.protocol;
    const clusteredMode =
      protocol === 'redis+cluster:' || protocol === 'rediss+cluster:';
    const sentinelMode =
      protocol === 'redis+sentinel:' || protocol === 'rediss+sentinel:';

    if (
      !sentinelMode &&
      Object.values(sentinelConfig).some(isNotNullOrUndefined)
    ) {
      throw new Error(
        'Redis Sentinel options require a redis+sentinel:// or rediss+sentinel:// redisUrl',
      );
    }

    const config = {
      url: rewrittenUrl,
      socket: {
        reconnectStrategy: (retries: number) => Math.min(retries * 100, 3000),
      },
      pingInterval: 30000,
    };

    let client: RedisClient;

    if (sentinelMode) {
      if (!sentinelConfig.redisSentinelName?.trim()) {
        throw new Error('redisSentinelName is required for Redis Sentinel');
      }

      const parsedUrl = parseUrl(rewrittenUrl)!;
      let nodeOptions: ReturnType<typeof NodeRedisClient.parseURL>;
      try {
        nodeOptions = NodeRedisClient.parseURL(rewrittenUrl);
      } catch {
        throw new Error('Invalid Redis Sentinel redisUrl');
      }
      const database = nodeOptions.database ?? 0;
      if (!Number.isSafeInteger(database) || database < 0) {
        throw new Error(
          'Redis Sentinel database must be a non-negative integer',
        );
      }
      if (parsedUrl.search || parsedUrl.hash) {
        throw new Error(
          'Redis Sentinel redisUrl must not contain a query or fragment',
        );
      }

      const tls = rewrittenUrl.startsWith('rediss://');
      client = createSentinel({
        RESP,
        name: sentinelConfig.redisSentinelName,
        sentinelRootNodes: [
          getSentinelNode(parsedUrl),
          ...coerceArray(sentinelConfig.redisSentinelNodes).map(
            parseSentinelNode,
          ),
        ],
        nodeClientOptions: {
          username: nodeOptions.username,
          password: nodeOptions.password,
          database,
          pingInterval: config.pingInterval,
          socket: { ...config.socket, tls },
        },
        sentinelClientOptions: {
          username: sentinelConfig.redisSentinelUsername,
          password: sentinelConfig.redisSentinelPassword,
          socket: {
            tls: sentinelConfig.redisSentinelTls ?? tls,
          },
        },
        replicaPoolSize: 0,
        scanInterval: 10000,
        passthroughClientErrorEvents: true,
      });
    } else if (clusteredMode) {
      const clusterConfig: RedisClusterOptions<
        RedisModules,
        RedisFunctions,
        RedisScripts,
        typeof RESP
      > = { rootNodes: [config], RESP };

      const parsedUrl = parseUrl(rewrittenUrl);
      if (parsedUrl?.username) {
        clusterConfig.defaults = {
          username: parsedUrl.username,
        };
      }

      if (parsedUrl?.password) {
        clusterConfig.defaults ??= {};
        clusterConfig.defaults.password = parsedUrl.password;
      }

      client = createCluster(clusterConfig);
    } else {
      client = createClient({ ...config, RESP });
    }

    // node-redis emits connection errors (e.g. a closed idle socket) as events
    // and reconnects on its own, but an unhandled `error` event exits the process
    client.on('error', (error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.once.warn({ err }, 'Redis cache connection error');
      logger.debug({ err }, 'Redis cache connection error');
    });

    const binaryClient = client.withTypeMapping({
      [RESP_TYPES.BLOB_STRING]: Buffer,
    }) as RedisBinaryClient;
    const cache = new PackageCacheRedis(client, binaryClient, rprefix);
    try {
      await client.connect();
    } catch (err) {
      await cache.destroy();
      throw err;
    }
    logger.debug('Redis cache connected');
    return cache;
  }

  private readonly client: RedisClient;
  private readonly binaryClient: RedisBinaryClient;
  private readonly rprefix: string;

  private constructor(
    client: RedisClient,
    binaryClient: RedisBinaryClient,
    rprefix: string,
  ) {
    super();
    this.client = client;
    this.binaryClient = binaryClient;
    this.rprefix = rprefix;
  }

  private getKey(namespace: PackageCacheNamespace, key: string): string {
    return `${this.rprefix}${namespace}-${key}`;
  }

  override async destroy(): Promise<void> {
    try {
      // https://github.com/redis/node-redis#disconnecting
      await this.client.destroy();
    } catch (err) {
      logger.warn({ err }, 'Redis cache destroy failed');
    }
  }

  protected override async readRaw(
    namespace: PackageCacheNamespace,
    key: string,
  ): Promise<Buffer | undefined> {
    const raw = await this.binaryClient.get(this.getKey(namespace, key));

    return raw ?? undefined;
  }

  protected override async writeRaw(
    namespace: PackageCacheNamespace,
    key: string,
    data: Buffer,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client.set(this.getKey(namespace, key), data, {
      EX: ttlSeconds,
    });
  }

  protected override async rm(
    namespace: PackageCacheNamespace,
    key: string,
  ): Promise<void> {
    logger.trace(
      { rprefix: this.rprefix, namespace, key },
      'Removing cache entry',
    );
    await this.client.del(this.getKey(namespace, key));
  }
}
