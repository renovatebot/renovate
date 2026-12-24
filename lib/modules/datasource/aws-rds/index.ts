import type { RDSClient } from '@aws-sdk/client-rds';
import { coerceArray } from '../../../util/array.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { Lazy } from '../../../util/lazy.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';

export class AwsRdsDatasource extends Datasource {
  static readonly id = 'aws-rds';

  private readonly rds: Lazy<Promise<RDSClient>>;

  constructor() {
    super(AwsRdsDatasource.id);
    this.rds = new Lazy(async () => {
      const { RDSClient } = await import('@aws-sdk/client-rds');
      return new RDSClient({});
    });
  }

  private async fetchReleases({
    packageName: serializedFilter,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const { DescribeDBEngineVersionsCommand } =
      await import('@aws-sdk/client-rds');
    const cmd = new DescribeDBEngineVersionsCommand({
      Filters: JSON.parse(serializedFilter),
    });
    const client = await this.rds.getValue();
    const response = await client.send(cmd);
    const versions = coerceArray(response.DBEngineVersions);
    return {
      releases: versions
        .filter((version) => version.EngineVersion)
        .map((version) => ({
          version: version.EngineVersion!,
          isDeprecated: version.Status === 'deprecated',
        })),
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
}
