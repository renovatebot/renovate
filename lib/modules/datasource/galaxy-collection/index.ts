import { isTruthy } from '@sindresorhus/is';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import * as p from '../../../util/promises.ts';
import { regEx } from '../../../util/regex.ts';
import { ensureTrailingSlash, joinUrlParts } from '../../../util/url.ts';
import * as pep440Versioning from '../../versioning/pep440/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, Release, ReleaseResult } from '../types.ts';
import {
  GalaxyV3,
  GalaxyV3DetailedVersion,
  GalaxyV3Versions,
} from './schema.ts';

const ansibleProtocolRegex = regEx(/^\S+\/api\/ansible\/.+/);
const repositoryRegex = regEx(
  /^\S+\/api\/galaxy\/content\/(?<repository>[^/]+)/,
);

const defaultRegistryUrl = 'https://galaxy.ansible.com/api/';

/**
 * Whether `url` is below the API of the public Ansible Galaxy, which serves
 * several repositories.
 */
function isPublicGalaxyUrl(url: string): boolean {
  return ensureTrailingSlash(url).startsWith(defaultRegistryUrl);
}

export class GalaxyCollectionDatasource extends Datasource {
  static readonly id = 'galaxy-collection';

  constructor() {
    super(GalaxyCollectionDatasource.id);
  }

  override supportsCustomRegistry(_packageName: string): boolean {
    return true;
  }

  override readonly registryStrategy = 'hunt';

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return [defaultRegistryUrl];
  }

  override readonly defaultVersioning = pep440Versioning.id;

  override readonly releaseTimestampSupport = true;
  override releaseTimestampNote =
    'The release timestamp is determined from the `created_at` field in the results.';
  // sourceUrl is returned in each release as well as the ReleaseResult
  // the one present in release result is the sourceUrl of the latest release
  override readonly sourceUrlSupport = 'release';
  override readonly sourceUrlNote =
    'The `sourceUrl` is determined from the `repository` field in the results.';

  private async fetchReleases({
    packageName,
    registryUrl,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const baseUrl = this.constructBaseUrl(registryUrl!, packageName);

    const baseProject = await this.fetchJsonOrNull(baseUrl, GalaxyV3);
    if (!baseProject) {
      return null;
    }

    const versionsUrl = ensureTrailingSlash(joinUrlParts(baseUrl, 'versions'));

    const rawReleases = await this.fetchJsonOrNull(
      versionsUrl,
      GalaxyV3Versions,
    );
    if (!rawReleases) {
      return null;
    }

    const releases = rawReleases.map((value) => {
      return {
        ...value,
        isDeprecated: baseProject.deprecated,
      };
    });

    // asynchronously get release details
    const enrichedReleases = await p.map(
      releases,
      (release) => this.getVersionDetails(versionsUrl, release),
      { concurrency: 4 },
    );

    // filter failed versions
    const filteredReleases = enrichedReleases.filter(isTruthy);
    // extract base information which are only provided on the release from the newest release

    // Find the source URL of the highest version release
    const sourceUrlOfHighestRelease = enrichedReleases.find(
      (release) => baseProject.highest_version.version === release.version,
    )?.sourceUrl;

    return {
      releases: filteredReleases,
      sourceUrl: sourceUrlOfHighestRelease,
    };
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return this.cached(
      {
        key: buildCacheKey(
          'getReleases',
          config.registryUrl,
          config.packageName,
        ),
        public: isPublicGalaxyUrl(config.registryUrl!),
        fallback: true,
      },
      () => this.fetchReleases(config),
    );
  }

  constructBaseUrl(registryUrl: string, packageName: string): string {
    const [namespace, projectName] = packageName.split('.');
    if (ansibleProtocolRegex.test(registryUrl)) {
      return ensureTrailingSlash(
        joinUrlParts(registryUrl, 'api/v3/collections', namespace, projectName),
      );
    }
    const repository =
      repositoryRegex.exec(registryUrl)?.groups?.repository ?? 'published';
    return ensureTrailingSlash(
      joinUrlParts(
        registryUrl,
        'v3/plugin/ansible/content',
        repository,
        'collections/index',
        namespace,
        projectName,
      ),
    );
  }

  private async fetchVersionDetails(
    versionsUrl: string,
    basicRelease: Release,
  ): Promise<Release> {
    const detailedVersionUrl = ensureTrailingSlash(
      joinUrlParts(versionsUrl, basicRelease.version),
    );
    const rawDetailedVersion = await this.fetchJson(
      detailedVersionUrl,
      GalaxyV3DetailedVersion,
    );

    return {
      ...rawDetailedVersion,
      isDeprecated: basicRelease.isDeprecated,
      releaseTimestamp: basicRelease.releaseTimestamp,
    };
  }

  getVersionDetails(
    versionsUrl: string,
    basicRelease: Release,
  ): Promise<Release> {
    return this.cached(
      {
        key: buildCacheKey(
          'getVersionDetails',
          versionsUrl,
          basicRelease.version,
        ),
        public: isPublicGalaxyUrl(versionsUrl),
        ttlMinutes: 10080, // 1 week
      },
      () => this.fetchVersionDetails(versionsUrl, basicRelease),
    );
  }
}
