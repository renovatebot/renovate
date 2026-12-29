import { isNonEmptyString } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { joinUrlParts } from '../../../util/url.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, ReleaseResult } from '../types.ts';
import { isOfficialRegistry } from '../util.ts';
import { datasource, registryUrl } from './common.ts';
import { EndoflifeDateVersions } from './schema.ts';

export class EndoflifeDateDatasource extends Datasource {
  static readonly id = datasource;

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return [registryUrl];
  }
  override readonly defaultVersioning = 'loose';

  override readonly releaseTimestampSupport = true;
  override readonly releaseTimestampNote =
    'The release timestamp is determined from the `releaseDate` field in the results.';

  constructor() {
    super(EndoflifeDateDatasource.id);
  }

  private async fetchReleases({
    registryUrl,
    packageName,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    if (!isNonEmptyString(registryUrl)) {
      return null;
    }

    logger.trace(`${datasource}.getReleases(${registryUrl}, ${packageName})`);

    const result: ReleaseResult = {
      releases: [],
    };

    const url = joinUrlParts(registryUrl, `${packageName}.json`);

    const body = await this.fetchJson(url, EndoflifeDateVersions);

    result.releases.push(...body);

    return result.releases.length ? result : null;
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return this.cached(
      {
        key: buildCacheKey(config.registryUrl, config.packageName),
        public: isOfficialRegistry(config.registryUrl, registryUrl),
        fallback: true,
      },
      () => this.fetchReleases(config),
    );
  }
}
