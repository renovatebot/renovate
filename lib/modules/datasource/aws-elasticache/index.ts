import {
  DescribeCacheEngineVersionsCommand,
  ElastiCacheClient,
} from '@aws-sdk/client-elasticache';
import { coerceArray } from '../../../util/array.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { Lazy } from '../../../util/lazy.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';

export class AwsElastiCacheDatasource extends Datasource {
  static readonly id = 'aws-elasticache';

  private readonly elastiCache: Lazy<ElastiCacheClient>;

  constructor() {
    super(AwsElastiCacheDatasource.id);
    this.elastiCache = new Lazy(() => new ElastiCacheClient({}));
  }

  private async fetchReleases({
    packageName: engine,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const cmd = new DescribeCacheEngineVersionsCommand({
      Engine: engine,
    });
    const response = await this.elastiCache.getValue().send(cmd);
    const versions = coerceArray(response.CacheEngineVersions);
    return {
      releases: versions
        .filter((version) => version.EngineVersion)
        .map((version) => ({
          version: version.EngineVersion!,
        })),
    };
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return this.cached(
      {
        key: buildCacheKey('getReleases', config.packageName),
        public: true,
        fallback: true,
      },
      () => this.fetchReleases(config),
    );
  }
}
