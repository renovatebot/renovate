import { XmlDocument } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import * as packageCache from '../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import type { Http } from '../../../util/http/index.ts';
import {
  getRegistryUrlReplacements,
  getUrlReplacement,
} from '../../../util/http/url-replacements.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import { ensureTrailingSlash } from '../../../util/url.ts';
import { compare } from '../../versioning/maven/compare.ts';
import mavenVersion, * as mavenVersioning from '../../versioning/maven/index.ts';
import { Datasource } from '../datasource.ts';
import type {
  GetReleasesConfig,
  PostprocessReleaseConfig,
  PostprocessReleaseResult,
  RegistryStrategy,
  Release,
  ReleaseResult,
} from '../types.ts';
import { MAVEN_CENTRAL_URLS, MAVEN_REPO } from './common.ts';
import type { MavenDependency, MetadataResults } from './types.ts';
import {
  MIRROR_NOT_FOUND_TTL_MINUTES,
  createUrlForDependencyPom,
  downloadMaven,
  downloadMavenXml,
  getDependencyInfo,
  getDependencyParts,
  getMavenUrl,
  resolveReleaseGitRef,
} from './util.ts';

function getLatestSuitableVersion(releases: Release[]): string | null {
  /* v8 ignore next -- TODO: add test */
  if (!releases?.length) {
    return null;
  }
  const allVersions = releases.map(({ version }) => version);
  const stableVersions = allVersions.filter((x) => mavenVersion.isStable(x));
  const versions = stableVersions.length ? stableVersions : allVersions;
  return versions.reduce((latestVersion, version) =>
    compare(version, latestVersion) === 1
      ? version
      : /* istanbul ignore next: hard to test */ latestVersion,
  );
}

function extractVersions(metadata: XmlDocument): MetadataResults {
  const res: MetadataResults = {};
  const versions = metadata.descendantWithPath('versioning.versions');
  const elements = versions?.childrenNamed('version');
  if (!elements) {
    return res;
  }
  res.versions = elements.map((el) => el.val);
  const latest = metadata.descendantWithPath('versioning.latest');
  if (latest?.val) {
    res.tags ??= {};
    res.tags.latest = latest.val;
  }
  const release = metadata.descendantWithPath('versioning.release');
  if (release?.val) {
    res.tags ??= {};
    res.tags.release = release.val;
  }

  return res;
}

export const defaultRegistryUrls = [MAVEN_REPO];

export class MavenDatasource extends Datasource {
  static id = 'maven';

  override readonly caching = true;

  override getDefaultRegistryUrls(_packageName: string): string[] {
    return defaultRegistryUrls;
  }

  override readonly defaultVersioning: string = mavenVersioning.id;

  override readonly registryStrategy: RegistryStrategy = 'merge';

  override readonly releaseTimestampSupport = true;
  override readonly releaseTimestampNote =
    'The release timestamp is determined from the `Last-Modified` header or the `lastModified` field in the results.';
  override readonly sourceUrlSupport = 'package';
  override readonly sourceUrlNote =
    'The source URL is determined from the `scm` tags in the results.';

  constructor(id = MavenDatasource.id, http?: Http) {
    super(id, http);
  }

  async fetchVersionsFromMetadata(
    dependency: MavenDependency,
    repoUrl: string,
  ): Promise<MetadataResults> {
    const metadataUrl = getMavenUrl(dependency, repoUrl, 'maven-metadata.xml');
    const metadataXmlResult = await downloadMavenXml(this.http, metadataUrl);
    return metadataXmlResult
      .transform(({ data: metadata, isCacheable }) => {
        const res = extractVersions(metadata);
        if (isCacheable === false) {
          res.isPrivate = true;
        }
        return res;
      })
      .onError((err) => {
        logger.debug(
          `Maven: error fetching versions for "${dependency.display}": ${err.type}`,
        );
      })
      .unwrapOr({});
  }

  async getReleases({
    packageName,
    registryUrl,
  }: GetReleasesConfig): Promise<ReleaseResult | null> {
    /* v8 ignore next -- should never happen */
    if (!registryUrl) {
      return null;
    }

    const dependency = getDependencyParts(packageName);
    const repoUrl = ensureTrailingSlash(registryUrl);

    const isGradlePlugin =
      // groupId
      packageName.includes('.gradle.plugin:') ||
      // artifactId
      packageName.endsWith('.gradle.plugin');
    if (
      isGradlePlugin &&
      MAVEN_CENTRAL_URLS.some((url) => repoUrl === ensureTrailingSlash(url))
    ) {
      logger.debug(
        `Maven: skipping Maven Central for suspected Gradle plugin "${packageName}"`,
      );
      return null;
    }

    logger.debug(`Looking up ${dependency.display} in repository ${repoUrl}`);

    const metadata = await this.fetchVersionsFromMetadata(dependency, repoUrl);
    if (!metadata.versions?.length) {
      return null;
    }
    const releases = metadata.versions.map((version) => ({ version }));

    logger.debug(
      `Found ${releases.length} new releases for ${dependency.display} in repository ${repoUrl}`,
    );

    const latestSuitableVersion = getLatestSuitableVersion(releases);
    let dependencyInfo;
    if (latestSuitableVersion) {
      dependencyInfo = await getDependencyInfo(
        this.http,
        dependency,
        repoUrl,
        latestSuitableVersion,
      );
    }

    const result: ReleaseResult = {
      ...dependency,
      ...dependencyInfo,
      releases,
    };
    if (metadata.tags) {
      result.tags = metadata.tags;
      if (result.tags.latest) {
        logger.debug(`Setting respectLatest=false for maven ${packageName}`);
        result.respectLatest = false;
      }
    }

    if (metadata.isPrivate) {
      result.isPrivate = true;
    }

    return result;
  }

  override async postprocessRelease(
    { packageName, registryUrl }: PostprocessReleaseConfig,
    release: Release,
  ): Promise<PostprocessReleaseResult> {
    const { version, versionOrig } = release;

    if (!packageName || !registryUrl) {
      return release;
    }

    const dependency = getDependencyParts(packageName);

    const pomUrl = await createUrlForDependencyPom(
      this.http,
      release.versionOrig ?? release.version,
      dependency,
      registryUrl,
    );

    const artifactUrl = getMavenUrl(dependency, registryUrl, pomUrl);

    // results of a mirror are cached apart from those of the original registry, chosen by the rewrite of the pom url
    const releaseKey = [registryUrl, packageName, versionOrig, version];
    const plainCacheKey = buildCacheKey('postprocessRelease', ...releaseKey);
    const mirrorCacheKey = buildCacheKey(
      'postprocessRelease',
      'mirror',
      ...getRegistryUrlReplacements(registryUrl, this.http.hostType),
      ...releaseKey,
    );
    const cacheKey = getUrlReplacement(
      artifactUrl.toString(),
      this.http.hostType,
    )
      ? mirrorCacheKey
      : plainCacheKey;
    const cachedResult = await packageCache.get<PostprocessReleaseResult>(
      'datasource-maven:postprocess-reject',
      cacheKey,
    );

    /* v8 ignore if: hard to test */
    if (cachedResult) {
      return cachedResult;
    }

    const fetchResult = await downloadMaven(this.http, artifactUrl);
    const { val, err } = fetchResult.unwrap();

    if (err) {
      if (err.type !== 'not-found') {
        return release;
      }
      // the rejection is stored under the key of the host which was requested
      if (err.isMirror) {
        await packageCache.set(
          'datasource-maven:postprocess-reject',
          mirrorCacheKey,
          'reject',
          MIRROR_NOT_FOUND_TTL_MINUTES,
        );
      } else {
        await packageCache.set(
          'datasource-maven:postprocess-reject',
          plainCacheKey,
          'reject',
          24 * 60,
        );
      }
      return 'reject';
    }

    if (val.lastModified) {
      release.releaseTimestamp = asTimestamp(val.lastModified);
    }

    try {
      const pom = new XmlDocument(val.data);
      const gitRef = await resolveReleaseGitRef(this.http, registryUrl, pom);
      if (gitRef) {
        release.gitRef = gitRef;
      }
    } catch (err) {
      // Git ref extraction is best-effort metadata and should not fail release lookup.
      logger.trace({ err }, 'Failed to extract git ref for Maven release');
    }

    return release;
  }
}
