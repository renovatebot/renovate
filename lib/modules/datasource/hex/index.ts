import { verify as verifySignature } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import upath from 'upath';
import dataFiles from '../../../data-files.generated.ts';
import { logger } from '../../../logger/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { rawExec } from '../../../util/exec/common.ts';
import { getChildProcessEnv } from '../../../util/exec/env.ts';
import { hash } from '../../../util/hash.ts';
import { memCacheProvider } from '../../../util/http/cache/memory-http-cache-provider.ts';
import { joinUrlParts, parseUrl } from '../../../util/url.ts';
import * as hexVersioning from '../../versioning/hex/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, Release, ReleaseResult } from '../types.ts';
import { HexRelease } from './schema.ts';
import { Package } from './v2/package.ts';
import { Signed } from './v2/signed.ts';

const defaultRegistryUrl = 'https://hex.pm';
const defaultHexRepositoryUrl = 'https://repo.hex.pm';
const defaultHexRepositoryName = 'hexpm';
const defaultHexRepositoryHostname = parseUrl(
  defaultHexRepositoryUrl,
)?.hostname;
const verifyScript = dataFiles.get('data/hex-verify.exs')!;
const gunzipAsync = promisify(gunzip);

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

function getExpectedRepositoryName(
  registryUrl: string,
  organizationName: string | null,
): string | null {
  if (organizationName) {
    return organizationName;
  }

  const hostname = parseUrl(registryUrl)?.hostname;
  return hostname === defaultHexRepositoryHostname
    ? defaultHexRepositoryName
    : null;
}

function isSignedPayloadValid(
  signed: Signed,
  publicKey: string,
  packageName: string,
): boolean {
  if (!signed.signature?.length) {
    logger.warn({ packageName }, 'hex: missing signature in V2 response');
    return false;
  }

  try {
    return verifySignature(
      'RSA-SHA512',
      signed.payload,
      publicKey,
      signed.signature,
    );
  } catch (err) {
    logger.warn({ err, packageName }, 'hex: invalid public key or signature');
    return false;
  }
}

function mapV2Releases(pkg: Package): Release[] {
  const releases: Release[] = [];

  for (const release of pkg.releases) {
    if (!release.version) {
      continue;
    }

    releases.push({
      version: release.version,
      ...(release.retired && { isDeprecated: true }),
    });
  }

  return releases;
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
    const decompressed = await gunzipAsync(body);
    const signed = Signed.decode(decompressed);

    if (hexpm) {
      const options = { noAuth: true, memCache: false };
      const lists = await Promise.all(
        ['intermediate', 'signing'].map((name) =>
          this.http.getBuffer(
            `${defaultHexRepositoryUrl}/keys/${name}`,
            options,
          ),
        ),
      );
      const freshness = headers['x-hex-freshness'];
      const fields = [
        ...lists.map(({ body }) => body),
        decompressed,
        Buffer.from(
          Array.isArray(freshness) ? freshness.join(',') : (freshness ?? ''),
        ),
      ];
      const input = [
        Math.floor(Date.now() / 1000),
        ...fields.map((field) => Buffer.from(field).toString('base64')),
      ].join('\n');
      const { stdout } = await rawExec(
        { command: ['elixir', '-e', verifyScript] },
        {
          input,
          // Start the VM outside the checkout; Erlang's code path includes ".".
          cwd: upath.dirname(process.execPath),
          env: getChildProcessEnv(['MIX_HOME', 'MIX_ARCHIVES']),
          timeout: 30000,
          redactOutput: true,
        },
      );
      if (stdout !== hash(Buffer.from(signed.payload), 'sha256')) {
        logger.warn({ packageName }, 'hex: untrusted registry response');
        return null;
      }
    } else {
      const publicKey = await this.getPublicKey(registryUrl);
      if (publicKey && !isSignedPayloadValid(signed, publicKey, packageName)) {
        return null;
      }
    }

    const pkg = Package.decode(signed.payload);

    if (pkg.name !== hexPackageName) {
      logger.warn(
        {
          packageName,
          registryUrl,
          expectedPackageName: hexPackageName,
          actualPackageName: pkg.name,
        },
        'hex: V2 package name mismatch',
      );
      return null;
    }

    const expectedRepositoryName = getExpectedRepositoryName(
      registryUrl,
      organizationName,
    );
    if (expectedRepositoryName && pkg.repository !== expectedRepositoryName) {
      logger.warn(
        {
          packageName,
          registryUrl,
          expectedRepositoryName,
          actualRepositoryName: pkg.repository,
        },
        'hex: V2 repository mismatch',
      );
      return null;
    }

    const releases = mapV2Releases(pkg);

    if (releases.length === 0) {
      return null;
    }

    return { releases };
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
