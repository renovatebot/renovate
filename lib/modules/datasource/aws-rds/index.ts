import type { AwsQueryFilter, AwsService } from '../../../util/aws/request.ts';
import {
  getAwsCredentialsProvider,
  getAwsQueryFilterParameters,
  sendAwsQueryRequest,
} from '../../../util/aws/request.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { Lazy } from '../../../util/lazy.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';

export class AwsRdsDatasource extends Datasource {
  static readonly id = 'aws-rds';

  private readonly rds: Lazy<AwsService>;

  constructor() {
    super(AwsRdsDatasource.id);
    this.rds = new Lazy(() => ({
      signingName: 'rds',
      endpointPrefix: 'rds',
      credentials: getAwsCredentialsProvider({}),
    }));
  }

  private async fetchReleases({
    packageName: serializedFilter,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const filters: AwsQueryFilter[] = JSON.parse(serializedFilter);
    // https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBEngineVersions.html
    const response = await sendAwsQueryRequest(
      this.http,
      this.rds.getValue(),
      'DescribeDBEngineVersions',
      '2014-10-31',
      getAwsQueryFilterParameters(filters, 'Filters.Filter', 'Values.Value'),
    );
    const versions = response
      .childrenNamed('DescribeDBEngineVersionsResult')
      .flatMap((result) => result.childrenNamed('DBEngineVersions'))
      .flatMap((dbEngineVersions) =>
        dbEngineVersions.childrenNamed('DBEngineVersion'),
      );
    return {
      releases: versions
        .filter((version) => version.valueWithPath('EngineVersion'))
        .map((version) => ({
          version: version.valueWithPath('EngineVersion')!,
          isDeprecated: version.valueWithPath('Status') === 'deprecated',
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
