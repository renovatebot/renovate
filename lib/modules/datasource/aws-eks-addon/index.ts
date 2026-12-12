import { isNonEmptyString, isTruthy } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import type { AwsService } from '../../../util/aws/request.ts';
import {
  getAwsCredentialsProvider,
  sendAwsRestJsonGetRequest,
} from '../../../util/aws/request.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import * as hostRules from '../../../util/host-rules.ts';
import * as awsEksAddonVersioning from '../../versioning/aws-eks-addon/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';
import { DescribeAddonVersionsResponse, EksAddonsFilter } from './schema.ts';

export class AwsEKSAddonDataSource extends Datasource {
  static readonly id = 'aws-eks-addon';

  override readonly defaultVersioning = awsEksAddonVersioning.id;
  private readonly services: Record<string, AwsService> = {};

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

    const query = new URLSearchParams({ addonName: filter.addonName });
    if (filter.kubernetesVersion) {
      query.set('kubernetesVersion', filter.kubernetesVersion);
    }
    query.set('maxResults', '1');
    // https://docs.aws.amazon.com/eks/latest/APIReference/API_DescribeAddonVersions.html
    const response = await sendAwsRestJsonGetRequest(
      this.http,
      this.getService(filter),
      '/addons/supported-versions',
      query,
      DescribeAddonVersionsResponse,
    );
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

  private getService({ region, profile }: EksAddonsFilter): AwsService {
    const serviceKey = `${region ?? 'default'}#${profile ?? 'default'}`;
    if (!(serviceKey in this.services)) {
      const hostRule = hostRules.find({
        hostType: AwsEKSAddonDataSource.id,
      });
      this.services[serviceKey] = {
        signingName: 'eks',
        endpointPrefix: 'eks',
        // an empty region falls back to the default region
        region: isNonEmptyString(region) ? region : undefined,
        credentials: getAwsCredentialsProvider(hostRule, profile),
      };
    }
    return this.services[serviceKey];
  }
}
