import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { isTruthy } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { isValidLocalPath, readLocalFile } from '../../../util/fs/index.ts';
import { HttpError } from '../../../util/http/index.ts';
import { isNotFound } from '../../../util/http/status.ts';
import { Json } from '../../../util/schema-utils/index.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import { joinUrlParts, trimTrailingSlash } from '../../../util/url.ts';
import { BzlmodVersion } from '../../versioning/bazel-module/bzlmod-version.ts';
import { id as bazelVersioningId } from '../../versioning/bazel-module/index.ts';
import { Datasource } from '../datasource.ts';
import type { GetReleasesConfig, Release, ReleaseResult } from '../types.ts';
import { Registry } from './bcr/registry.ts';
import { BazelModuleMetadata } from './schema.ts';

const gunzipAsync = promisify(gunzip);

/** Commit dates of BCR module versions, keyed by module name and version. */
type BcrCommitDates = Record<string, Record<string, string>>;

export class BazelDatasource extends Datasource {
  static readonly id = 'bazel';

  static readonly bazelCentralRepoUrl =
    'https://raw.githubusercontent.com/bazelbuild/bazel-central-registry/main';

  static readonly bcrRegistryDumpUrl =
    'https://registry.bazel.build/registry.pb.gz';

  private static readonly bcrRegistryUrls = new Set([
    BazelDatasource.bazelCentralRepoUrl,
    'https://bcr.bazel.build',
  ]);

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return [BazelDatasource.bazelCentralRepoUrl];
  }
  override readonly registryStrategy = 'hunt';
  override supportsCustomRegistry(_packageName: string): boolean {
    return true;
  }
  override readonly defaultVersioning = bazelVersioningId;

  override readonly releaseTimestampSupport = true;
  override readonly releaseTimestampNote =
    'The release timestamp is only available for the Bazel Central Registry. It is the time at which the version was added to the registry, as listed in `https://registry.bazel.build/registry.pb.gz`.';

  static packageMetadataPath(packageName: string): string {
    return `/modules/${packageName}/metadata.json`;
  }

  constructor() {
    super(BazelDatasource.id);
  }

  private async fetchReleases({
    registryUrl,
    packageName,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    const path = BazelDatasource.packageMetadataPath(packageName);
    const url = joinUrlParts(registryUrl!, path);
    const result: ReleaseResult = { releases: [] };
    try {
      let metadata: BazelModuleMetadata;
      const FILE_PREFIX = 'file://';
      if (url.startsWith(FILE_PREFIX)) {
        const filePath = url.slice(FILE_PREFIX.length);
        if (!isValidLocalPath(filePath)) {
          return null;
        }
        const fileContent = await readLocalFile(filePath, 'utf8');
        if (!fileContent) {
          return null;
        }
        metadata = Json.pipe(BazelModuleMetadata).parse(fileContent);
      } else {
        const response = await this.http.getJson(url, BazelModuleMetadata);
        metadata = response.body;
      }

      result.releases = metadata.versions
        .map((v) => new BzlmodVersion(v))
        .sort(BzlmodVersion.defaultCompare)
        .map((bv) => {
          const release: Release = { version: bv.original };
          if (isTruthy(metadata.yanked_versions?.[bv.original])) {
            release.isDeprecated = true;
          }
          return release;
        });
      if (metadata.homepage) {
        result.homepage = metadata.homepage;
      }
    } catch (err) {
      if (err instanceof HttpError) {
        if (isNotFound(err)) {
          return null;
        }
        throw new ExternalHostError(err);
      }
      this.handleGenericErrors(err);
    }

    if (!result.releases.length) {
      return null;
    }

    if (BazelDatasource.bcrRegistryUrls.has(trimTrailingSlash(registryUrl!))) {
      await this.addBcrReleaseTimestamps(packageName, result.releases);
    }

    return result;
  }

  private getBcrCommitDates(): Promise<BcrCommitDates> {
    return this.cached(
      {
        namespace: 'datasource-bazel:bcr-commit-dates',
        key: BazelDatasource.bcrRegistryDumpUrl,
        fallback: true,
      },
      async () => {
        const { body } = await this.http.getBuffer(
          BazelDatasource.bcrRegistryDumpUrl,
        );
        const registry = Registry.decode(await gunzipAsync(body));
        const commitDates: BcrCommitDates = {};
        for (const { name, versions } of registry.modules) {
          const dates: Record<string, string> = {};
          for (const { version, commit } of versions) {
            dates[version] = commit?.date ?? '';
          }
          commitDates[name] = dates;
        }
        return commitDates;
      },
    );
  }

  private async addBcrReleaseTimestamps(
    packageName: string,
    releases: Release[],
  ): Promise<void> {
    let commitDates: Record<string, string> | undefined;
    try {
      commitDates = (await this.getBcrCommitDates())[packageName];
    } catch (err) {
      logger.debug(
        { err },
        'bazel: failed to fetch release timestamps from the Bazel Central Registry',
      );
      return;
    }

    for (const release of releases) {
      const releaseTimestamp = asTimestamp(commitDates?.[release.version]);
      if (releaseTimestamp) {
        release.releaseTimestamp = releaseTimestamp;
      }
    }
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return this.cached(
      {
        key: buildCacheKey(config.registryUrl, config.packageName),
        fallback: true,
      },
      () => this.fetchReleases(config),
    );
  }
}
