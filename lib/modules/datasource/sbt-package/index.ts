import { isNullOrUndefined } from '@sindresorhus/is';
import upath from 'upath';
import { XmlDocument } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { Http } from '../../../util/http/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import {
  ensureTrailingSlash,
  parseUrl,
  trimTrailingSlash,
} from '../../../util/url.ts';
import * as ivyVersioning from '../../versioning/ivy/index.ts';
import { compare } from '../../versioning/maven/compare.ts';
import { MAVEN_REPO } from '../maven/common.ts';
import { MavenDatasource } from '../maven/index.ts';
import {
  downloadHttpProtocol,
  getDependencyParts,
  getMavenUrl,
} from '../maven/util.ts';
import type {
  GetReleasesConfig,
  PostprocessReleaseConfig,
  PostprocessReleaseResult,
  RegistryStrategy,
  Release,
  ReleaseResult,
} from '../types.ts';
import { extractPageLinks, getLatestVersion } from './util.ts';

interface ScalaDepCoordinate {
  groupId: string;
  artifactId: string;
  scalaVersion?: string;
}

interface PomInfo {
  homepage?: string;
  sourceUrl?: string;
  releaseTimestamp?: Timestamp;
  isPrivate?: boolean;
}

/** Returns the package cache key of the package URLs found for a package. */
function getPackageUrlsCacheKey(
  registryUrl: string,
  packageName: string,
): string {
  return buildCacheKey('package-urls', registryUrl, packageName);
}

export class SbtPackageDatasource extends MavenDatasource {
  static override readonly id = 'sbt-package';

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return [MAVEN_REPO];
  }

  override readonly defaultVersioning = ivyVersioning.id;

  override readonly registryStrategy: RegistryStrategy = 'hunt';

  override readonly sourceUrlSupport = 'package';
  override readonly sourceUrlNote =
    'The source URL is determined from the `scm` tags in the results.';

  constructor(id = SbtPackageDatasource.id) {
    super(id, new Http('sbt'));
  }

  protected static parseDepCoordinate(packageName: string): ScalaDepCoordinate {
    const [groupId, javaArtifactId] = packageName.split(':');
    const [artifactId, scalaVersion] = javaArtifactId.split('_');
    return { groupId, artifactId, scalaVersion };
  }

  async getSbtReleases(
    registryUrl: string,
    packageName: string,
  ): Promise<ReleaseResult | null> {
    const { groupId, artifactId, scalaVersion } =
      SbtPackageDatasource.parseDepCoordinate(packageName);

    const groupIdSplit = groupId.split('.');
    const repoRootUrl = ensureTrailingSlash(registryUrl);

    const validRootUrlKey = buildCacheKey(
      'valid-root-url',
      registryUrl,
      packageName,
    );
    const validRootUrl = await packageCache.get<string>(
      'datasource-sbt-package',
      validRootUrlKey,
    );

    const packageRootUrls: string[] = [];
    // istanbul ignore if: not easily testable
    if (validRootUrl) {
      packageRootUrls.push(validRootUrl);
    } else {
      function packageRootUrlWith(sep: string): string {
        return `${repoRootUrl}${groupIdSplit.join(sep)}`;
      }
      packageRootUrls.push(ensureTrailingSlash(packageRootUrlWith('/')));
      packageRootUrls.push(ensureTrailingSlash(packageRootUrlWith('.')));
    }

    let isPrivate = false;
    let dependencyUrl: string | undefined;
    let packageUrls: string[] | undefined;
    for (const packageRootUrl of packageRootUrls) {
      const { val: packageRootFetch } = (
        await downloadHttpProtocol(this.http, packageRootUrl)
      ).unwrap();
      const packageRootContent = packageRootFetch?.data;
      if (!packageRootContent) {
        continue;
      }
      if (packageRootFetch.isCacheable === false) {
        isPrivate = true;
      }

      await packageCache.set(
        'datasource-sbt-package',
        validRootUrlKey,
        packageRootUrl,
        30 * 24 * 60,
      );

      dependencyUrl = trimTrailingSlash(packageRootUrl);

      const parsedPackageRootUrl = parseUrl(packageRootUrl);
      if (!parsedPackageRootUrl) {
        logger.warn({ packageRootUrl }, 'Failed to parse packageURL');
        continue;
      }
      const rootPath = parsedPackageRootUrl.pathname;
      const artifactSubdirs = extractPageLinks(packageRootContent, (href) => {
        const path = href.replace(rootPath, '');

        if (
          path.startsWith(`${artifactId}_native`) ||
          path.startsWith(`${artifactId}_sjs`)
        ) {
          return null;
        }

        if (path === artifactId || path.startsWith(`${artifactId}_`)) {
          return ensureTrailingSlash(`${packageRootUrl}${path}`);
        }

        return null;
      });

      if (scalaVersion) {
        const scalaSubdir = artifactSubdirs.find((x) =>
          x.endsWith(`/${artifactId}_${scalaVersion}/`),
        );
        // v8 ignore else -- needs a nested directory listing fixture
        if (scalaSubdir) {
          packageUrls = [scalaSubdir];
          break;
        }
      }

      packageUrls = artifactSubdirs;
      break;
    }

    if (!packageUrls) {
      return null;
    }

    const invalidPackageUrlsKey = buildCacheKey(
      'invalid-package-urls',
      registryUrl,
      packageName,
    );
    const invalidPackageUrls = new Set(
      await packageCache.get<string[]>(
        'datasource-sbt-package',
        invalidPackageUrlsKey,
      ),
    );
    packageUrls = packageUrls.filter((url) => !invalidPackageUrls.has(url));

    const allVersions = new Set<string>();
    for (const pkgUrl of packageUrls) {
      const parsedPkgUrl = parseUrl(pkgUrl);
      if (!parsedPkgUrl) {
        invalidPackageUrls.add(pkgUrl);
        continue;
      }

      const { val: packageFetch } = (
        await downloadHttpProtocol(this.http, pkgUrl)
      ).unwrap();
      const packageContent = packageFetch?.data;
      // istanbul ignore if
      if (!packageContent) {
        invalidPackageUrls.add(pkgUrl);
        continue;
      }
      if (packageFetch.isCacheable === false) {
        isPrivate = true;
      }

      const rootPath = parsedPkgUrl.pathname;
      const versions = extractPageLinks(packageContent, (href) => {
        const path = href.replace(rootPath, '');
        if (path.startsWith('.')) {
          return null;
        }

        return path;
      });

      for (const version of versions) {
        allVersions.add(version);
      }
    }

    if (invalidPackageUrls.size > 0) {
      await packageCache.set(
        'datasource-sbt-package',
        invalidPackageUrlsKey,
        [...invalidPackageUrls],
        30 * 24 * 60,
      );
    }

    // v8 ignore else -- an empty list returns before reaching here
    if (packageUrls.length > 0) {
      await packageCache.set(
        'datasource-sbt-package',
        getPackageUrlsCacheKey(registryUrl, packageName),
        packageUrls,
        30 * 24 * 60,
      );
    }

    const versions = [...allVersions];
    if (!versions.length) {
      return null;
    }

    const releases: Release[] = [...allVersions]
      .sort(compare)
      .map((version) => ({ version }));
    const res: ReleaseResult = { releases, dependencyUrl };

    const latestVersion = getLatestVersion(versions);
    const pomInfo = await this.getPomInfo(
      registryUrl,
      packageName,
      latestVersion,
      packageUrls,
    );

    if (pomInfo?.homepage) {
      res.homepage = pomInfo.homepage;
    }

    if (pomInfo?.sourceUrl) {
      res.sourceUrl = pomInfo.sourceUrl;
    }

    if (isPrivate || pomInfo?.isPrivate) {
      res.isPrivate = true;
    }

    return res;
  }

  async getPomInfo(
    registryUrl: string,
    packageName: string,
    version: string | null,
    pkgUrls?: string[],
  ): Promise<PomInfo | null> {
    // istanbul ignore next: will be covered later
    let packageUrls = pkgUrls;
    if (isNullOrUndefined(packageUrls)) {
      packageUrls = await packageCache.get<string[]>(
        'datasource-sbt-package',
        getPackageUrlsCacheKey(registryUrl, packageName),
      );
    }

    // istanbul ignore if
    if (!packageUrls?.length) {
      return null;
    }

    // istanbul ignore if
    if (!version) {
      return null;
    }

    const invalidPomFilesKey = buildCacheKey(
      'invalid-pom-files',
      registryUrl,
      packageName,
      version,
    );
    const invalidPomFiles = new Set(
      await packageCache.get<string[]>(
        'datasource-sbt-package',
        invalidPomFilesKey,
      ),
    );

    async function saveCache(): Promise<void> {
      if (invalidPomFiles.size > 0) {
        await packageCache.set(
          'datasource-sbt-package',
          invalidPomFilesKey,
          [...invalidPomFiles],
          30 * 24 * 60,
        );
      }
    }

    for (const packageUrl of packageUrls) {
      const artifactDir = upath.basename(packageUrl);
      const [artifact] = artifactDir.split('_');

      for (const pomFilePrefix of [artifactDir, artifact]) {
        const pomFileName = `${pomFilePrefix}-${version}.pom`;
        const pomUrl = `${packageUrl}${version}/${pomFileName}`;
        if (invalidPomFiles.has(pomUrl)) {
          continue;
        }

        const res = await downloadHttpProtocol(this.http, pomUrl);
        const { val } = res.unwrap();
        if (!val) {
          invalidPomFiles.add(pomUrl);
          continue;
        }

        const result: PomInfo = {};

        if (val.isCacheable === false) {
          result.isPrivate = true;
        }

        const releaseTimestamp = asTimestamp(val.lastModified);
        if (releaseTimestamp) {
          result.releaseTimestamp = releaseTimestamp;
        }

        const pomXml = new XmlDocument(val.data);

        const homepage = pomXml.valueWithPath('url');
        if (homepage) {
          result.homepage = homepage;
        }

        const sourceUrl = pomXml.valueWithPath('scm.url');
        if (sourceUrl) {
          result.sourceUrl = sourceUrl
            .replace(regEx(/^scm:/), '')
            .replace(regEx(/^git:/), '')
            .replace(regEx(/^git@github.com:/), 'https://github.com/')
            .replace(regEx(/\.git$/), '');
        }

        await saveCache();
        return result;
      }
    }

    await saveCache();
    return null;
  }

  override async getReleases(
    config: GetReleasesConfig,
  ): Promise<ReleaseResult | null> {
    const { packageName, registryUrl } = config;
    // istanbul ignore if
    if (!registryUrl) {
      return null;
    }

    const dependency = getDependencyParts(packageName);
    const scalaArtifact = regEx(
      /^(?<artifact>.+)_\d+(?:\.\d+)*(?:-[\w.-]+)?$/,
    ).exec(dependency.name ?? '');
    if (scalaArtifact?.groups) {
      const mavenReleases = await super.getReleases(
        config,
        scalaArtifact.groups.artifact,
      );
      if (mavenReleases) {
        const packageUrl = getMavenUrl(dependency, registryUrl, '');
        await packageCache.set(
          'datasource-sbt-package',
          getPackageUrlsCacheKey(registryUrl, packageName),
          [packageUrl.href],
          30 * 24 * 60,
        );
        return {
          ...mavenReleases,
          dependencyUrl: trimTrailingSlash(new URL('..', packageUrl).href),
        };
      }

      return this.getSbtReleases(registryUrl, packageName);
    }

    const sbtReleases = await this.getSbtReleases(registryUrl, packageName);
    return sbtReleases ?? super.getReleases(config);
  }

  private async _postprocessRelease(
    config: PostprocessReleaseConfig,
    release: Release,
  ): Promise<PostprocessReleaseResult> {
    /* v8 ignore next -- should never happen */
    if (!config.registryUrl) {
      return release;
    }

    const res = await this.getPomInfo(
      config.registryUrl,
      config.packageName,
      release.version,
    );

    // v8 ignore else -- needs a pom fixture carrying no timestamp
    if (res?.releaseTimestamp) {
      release.releaseTimestamp = res.releaseTimestamp;
    }

    return release;
  }

  override postprocessRelease(
    config: PostprocessReleaseConfig,
    release: Release,
  ): Promise<PostprocessReleaseResult> {
    return withCache(
      {
        namespace: 'datasource-sbt-package',
        key: buildCacheKey(
          'postprocessRelease',
          config.registryUrl,
          config.packageName,
          release.version,
        ),
        ttlMinutes: 30 * 24 * 60,
      },
      () => this._postprocessRelease(config, release),
    );
  }
}
