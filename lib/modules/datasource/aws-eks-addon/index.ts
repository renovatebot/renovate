import type { EKSClient } from '@aws-sdk/client-eks';
import { isTruthy } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import * as hostRules from '../../../util/host-rules.ts';
import * as awsEksAddonVersioning from '../../versioning/aws-eks-addon/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';
import { EksAddonsFilter } from './schema.ts';

export class AwsEKSAddonDataSource extends Datasource {
  static readonly id = 'aws-eks-addon';

  override readonly defaultVersioning = awsEksAddonVersioning.id;
  private readonly clients: Record<string, Promise<EKSClient>> = {};

  constructor() {
    super(AwsEKSAddonDataSource.id);
  }

  private async fetchReleases({
    packageName: serializedFilter,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const res = EksAddonsFilter.safeParse(serializedFilter);
    if (!res.success) {
      logger.warn(
        { err: res.error, serializedFilter },
        'Error parsing eks-addons config.',
      );
      return null;
    }

    const filter = res.data;

    const { DescribeAddonVersionsCommand } =
      await import('@aws-sdk/client-eks');
    const cmd = new DescribeAddonVersionsCommand({
      kubernetesVersion: filter.kubernetesVersion,
      addonName: filter.addonName,
      maxResults: 1,
    });
    const client = await this.getClient(filter);
    const response = await client.send(cmd);
    const addons = coerceArray(response.addons);
    return {
      releases: addons
        .flatMap((addon) => {
          return addon.addonVersions;
        })
        .filter(isTruthy)
        .map((versionInfo) => ({
          version: versionInfo.addonVersion ?? '',
          default:
            versionInfo.compatibilities?.some((comp) => comp.defaultVersion) ??
            false,
          compatibleWith: versionInfo.compatibilities?.flatMap(
            (comp) => comp.clusterVersion,
          ),
        }))
        .filter((release) => release.version && release.version !== '')
        .filter((release) => {
          if (filter.default) {
            return release.default && release.default === filter.default;
          }
          return true;
        }),
    };
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return this.cached(
      {
        key: buildCacheKey('getReleases', config.packageName),
        fallback: true,
      },
      () => this.fetchReleases(config),
    );
  }

  private getClient({ region, profile }: EksAddonsFilter): Promise<EKSClient> {
    const clientKey = `${region ?? 'default'}#${profile ?? 'default'}`;
    this.clients[clientKey] ??= this.createClient(region, profile);
    return this.clients[clientKey];
  }

  private async createClient(
    region: string | undefined,
    profile: string | undefined,
  ): Promise<EKSClient> {
    const { password, token, username } = hostRules.find({
      hostType: AwsEKSAddonDataSource.id,
    });
    const { EKSClient } = await import('@aws-sdk/client-eks');
    let credentials;
    if (username && password) {
      credentials = {
        accessKeyId: username,
        secretAccessKey: password,
        sessionToken: token,
      };
    } else {
      const { fromNodeProviderChain } =
        await import('@aws-sdk/credential-providers');
      credentials = fromNodeProviderChain(profile ? { profile } : undefined);
    }
    return new EKSClient({
      ...(region && { region }),
      credentials,
    });
  }
}
