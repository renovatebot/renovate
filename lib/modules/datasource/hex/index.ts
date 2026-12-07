import upath from 'upath';
import dataFiles from '../../../data-files.generated.ts';
import { logger } from '../../../logger/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { rawExec } from '../../../util/exec/common.ts';
import { getChildProcessEnv } from '../../../util/exec/env.ts';
import { memCacheProvider } from '../../../util/http/cache/memory-http-cache-provider.ts';
import { joinUrlParts, parseUrl } from '../../../util/url.ts';
import * as hexVersioning from '../../versioning/hex/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';
import { HexRelease, RegistryReleases } from './schema.ts';

const defaultRegistryUrl = 'https://hex.pm';
const defaultHexRepositoryUrl = 'https://repo.hex.pm';
const registryScript = dataFiles.get('data/hex-registry.exs')!;

interface ParsedPackageName {
  hexPackageName: string;
  organizationName: string | null;
  organizationUrlPrefix: string;
}

function parsePackageName(packageName: string): ParsedPackageName {
  const [hexPackageName, organizationName] = packageName.split(':');
  const organizationUrlPrefix = organizationName
    ? `repos/${organizationName}/`
    : '';
  return {
    hexPackageName,
    organizationName: organizationName ?? null,
    organizationUrlPrefix,
  };
}

export class HexDatasource extends Datasource {
  static readonly id = 'hex';

  constructor() {
    super(HexDatasource.id);
  }

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return [defaultRegistryUrl];
  }

  override readonly defaultVersioning = hexVersioning.id;

  override readonly releaseTimestampSupport = true;
  override readonly releaseTimestampNote =
    'The release timestamp is determined the `inserted_at` field in the results.';
  override readonly sourceUrlSupport = 'package';
  override readonly sourceUrlNote =
    'The source URL is determined from the `Github` field in the results.';

  private async getReleasesViaJsonApi({
    packageName,
    registryUrl,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    /* v8 ignore if -- should never happen */
    if (!registryUrl) {
      return null;
    }

    const { hexPackageName, organizationUrlPrefix } =
      parsePackageName(packageName);

    const hexUrl = joinUrlParts(
      registryUrl,
      `/api/${organizationUrlPrefix}packages/${hexPackageName}`,
    );

    return this.fetchJsonOrNull(hexUrl, HexRelease);
  }

  private async getReleasesViaV2Protocol({
    packageName,
    registryUrl,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    /* v8 ignore if -- should never happen */
    if (!registryUrl) {
      return null;
    }

    const { hexPackageName, organizationName, organizationUrlPrefix } =
      parsePackageName(packageName);

    const url = joinUrlParts(
      registryUrl,
      `/${organizationUrlPrefix}packages/${hexPackageName}`,
    );

    const hexpm = parseUrl(registryUrl)?.origin === defaultHexRepositoryUrl;
    const { body, headers } = await this.http.getBuffer(
      url,
      hexpm ? { memCache: false } : {},
    );
    const freshness = headers['x-hex-freshness'];
    const trust = await this.getRegistryTrust(registryUrl, hexpm);
    const defaultRepository = hexpm ? 'hexpm' : null;
    const { stdout } = await rawExec(
      { command: ['elixir', '-e', registryScript] },
      {
        input: JSON.stringify({
          name: hexPackageName,
          repository: organizationName ?? defaultRepository,
          record: Buffer.from(body).toString('base64'),
          headers: {
            'x-hex-freshness': Array.isArray(freshness)
              ? freshness.join(',')
              : freshness,
          },
          ...trust,
        }),
        // Erlang's code path includes the current directory.
        cwd: upath.dirname(process.execPath),
        env: getChildProcessEnv(['MIX_HOME', 'MIX_ARCHIVES']),
        timeout: 30000,
        redactOutput: true,
      },
    );
    if (stdout === 'unsupported-runtime') {
      throw new Error(
        'Hex registry lookups require Erlang/OTP 27+ and Hex 2.8.0+. Update the worker with mix local.hex --force.',
      );
    }
    const releases = RegistryReleases.parse(stdout);
    return releases.length ? { releases } : null;
  }

  private async getRegistryTrust(
    registryUrl: string,
    hexpm: boolean,
  ): Promise<{ keys: Record<string, string> } | { publicKey: string | null }> {
    if (!hexpm) {
      return { publicKey: await this.getPublicKey(registryUrl) };
    }
    const entries = await Promise.all(
      ['intermediate', 'signing'].map(async (name) => {
        const { body } = await this.http.getBuffer(
          `${defaultHexRepositoryUrl}/keys/${name}`,
          { noAuth: true, memCache: false },
        );
        return [name, Buffer.from(body).toString('base64')] as const;
      }),
    );
    return { keys: Object.fromEntries(entries) };
  }

  private async getPublicKey(registryUrl: string): Promise<string | null> {
    const url = joinUrlParts(registryUrl, '/public_key');

    try {
      const { body } = await this.http.getText(url, {
        cacheProvider: memCacheProvider,
      });
      const publicKey = body.trim();

      if (publicKey.length === 0) {
        logger.warn({ registryUrl, url }, 'hex: empty V2 public key response');
        return null;
      }

      return publicKey;
    } catch (err) {
      logger.warn(
        { err, registryUrl, url },
        'hex: failed to fetch V2 public key, falling back to unsigned payload',
      );
      return null;
    }
  }

  private async _getReleases(
    config: GetReleasesConfig,
  ): Promise<ReleaseResult | null> {
    if (HexDatasource.isDefaultRegistry(config.registryUrl)) {
      return this.getReleasesViaJsonApi(config);
    }

    try {
      return await this.getReleasesViaV2Protocol(config);
    } catch (err) {
      logger.warn(
        {
          registryUrl: config.registryUrl,
          packageName: config.packageName,
          err,
        },
        'hex: error fetching package via V2 protocol',
      );
      this.handleGenericErrors(err as Error);
    }
  }

  private static isDefaultRegistry(registryUrl: string | undefined): boolean {
    return !registryUrl || registryUrl === defaultRegistryUrl;
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    if (parseUrl(config.registryUrl)?.origin === defaultHexRepositoryUrl) {
      return this._getReleases(config);
    }
    const isDefault = HexDatasource.isDefaultRegistry(config.registryUrl);
    const registryUrl = isDefault ? defaultRegistryUrl : config.registryUrl;

    return withCache(
      {
        namespace: `datasource-${HexDatasource.id}`,
        key: buildCacheKey(registryUrl, config.packageName),
        public: isDefault,
        fallback: true,
      },
      () => this._getReleases(config),
    );
  }
}
