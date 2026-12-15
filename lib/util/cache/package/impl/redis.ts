import type {
  RedisClientOptions,
  RedisClientType,
  RedisClusterOptions,
  RedisClusterType,
  RedisFunctions,
  RedisModules,
  RedisScripts,
  TypeMapping,
} from '@redis/client';
import { RESP_TYPES, createClient, createCluster } from '@redis/client';
import type { AllConfig } from '../../../../config/types.ts';
import { logger } from '../../../../logger/index.ts';
import { readSystemFile } from '../../../fs/index.ts';
import { regEx } from '../../../regex.ts';
import { parseUrl } from '../../../url.ts';
import type { PackageCacheNamespace } from '../types.ts';
import { PackageCacheBase } from './base.ts';

export function normalizeRedisUrl(url: string): string {
  return url.replace(
    regEx(/^(?<scheme>rediss?)\+cluster:\/\//),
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
    >;

interface RedisBinaryClient {
  get(key: string): Promise<Buffer | null>;
}

export class PackageCacheRedis extends PackageCacheBase {
  static async create(
    url: string,
    prefix: string | undefined,
    tlsConfig: Pick<
      AllConfig,
      'redisCertificate' | 'redisPrivateKey' | 'redisCertificateAuthority'
    > = {},
  ): Promise<PackageCacheRedis> {
    const rprefix = prefix ?? '';
    logger.debug('Redis cache init');

    const rewrittenUrl = normalizeRedisUrl(url);
    const clusteredMode = rewrittenUrl !== url;
    const tls = rewrittenUrl.startsWith('rediss://');

    if (!!tlsConfig.redisCertificate !== !!tlsConfig.redisPrivateKey) {
      throw new Error(
        'redisCertificate and redisPrivateKey must be configured together',
      );
    }

    const hasTlsConfig =
      !!tlsConfig.redisCertificate ||
      !!tlsConfig.redisPrivateKey ||
      !!tlsConfig.redisCertificateAuthority;
    if (!tls && hasTlsConfig) {
      throw new Error(
        'Redis TLS options require a rediss:// or rediss+cluster:// redisUrl',
      );
    }

    const socket: NonNullable<RedisClientOptions['socket']> = tls
      ? { tls: true }
      : {};
    socket.reconnectStrategy = (retries: number) =>
      Math.min(retries * 100, 3000);
    if (socket.tls) {
      for (const [option, key] of [
        ['redisCertificate', 'cert'],
        ['redisPrivateKey', 'key'],
        ['redisCertificateAuthority', 'ca'],
      ] as const) {
        const path = tlsConfig[option];
        if (path) {
          try {
            socket[key] = await readSystemFile(path);
          } catch (err) {
            throw new Error(`Failed to read ${option} file`, { cause: err });
          }
        }
      }
    }

    const config = {
      url: rewrittenUrl,
      socket,
      pingInterval: 30000,
    };

    let client: RedisClient;

    if (clusteredMode) {
      const clusterConfig: RedisClusterOptions<
        RedisModules,
        RedisFunctions,
        RedisScripts,
        typeof RESP
      > = { rootNodes: [config], RESP };

      const parsedUrl = parseUrl(rewrittenUrl);
      if (tls) {
        // Root-node TLS options are not inherited by discovered cluster nodes.
        clusterConfig.defaults = { socket: { ...socket } };
      }

      if (parsedUrl?.username) {
        clusterConfig.defaults ??= {};
        clusterConfig.defaults.username = parsedUrl.username;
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
    client.on('error', (err: Error) => {
      logger.once.warn({ err }, 'Redis cache connection error');
      logger.debug({ err }, 'Redis cache connection error');
    });

    await client.connect();
    logger.debug('Redis cache connected');
    const binaryClient = client.withTypeMapping({
      [RESP_TYPES.BLOB_STRING]: Buffer,
    }) as RedisBinaryClient;
    return new PackageCacheRedis(client, binaryClient, rprefix);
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

  override destroy(): Promise<void> {
    try {
      // https://github.com/redis/node-redis#disconnecting
      this.client.destroy();
    } catch (err) {
      logger.warn({ err }, 'Redis cache destroy failed');
    }
    return Promise.resolve();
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
