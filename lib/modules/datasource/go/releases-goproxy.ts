import {
  isNonEmptyString,
  isNonEmptyStringAndNotWhitespace,
  isString,
  isTruthy,
} from '@sindresorhus/is';
import { DateTime } from 'luxon';
import type { ConstraintsFilter } from '../../../config/types.ts';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { filterMap } from '../../../util/filter-map.ts';
import { GithubHttp } from '../../../util/http/github.ts';
import { HttpError } from '../../../util/http/index.ts';
import { isForbidden, isGone, isNotFound } from '../../../util/http/status.ts';
import * as p from '../../../util/promises.ts';
import { newlineRegex, regEx } from '../../../util/regex.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import { joinUrlParts } from '../../../util/url.ts';
import goVersioning from '../../versioning/go-mod-directive/index.ts';
import {
  api as gomodVersioning,
  parseVersionCommit,
} from '../../versioning/gomod/index.ts';
import { Datasource } from '../datasource.ts';
import { GithubReleasesDatasource } from '../github-releases/index.ts';
import type {
  GetReleasesConfig,
  PostprocessReleaseConfig,
  PostprocessReleaseResult,
  Release,
  ReleaseResult,
} from '../types.ts';
import { BaseGoDatasource } from './base.ts';
import { getSourceUrl, isPublicGoPackage } from './common.ts';
import { getGoEnv, publicGoproxyUrl } from './env.ts';
import {
  getGithubRepository,
  getGithubSource,
  getGithubTimestamps,
  githubRefinementDays,
  isLaterTimestamp,
  storeGithubSource,
} from './github-timestamps.ts';
import { parseGoproxy, parseNoproxy } from './goproxy-parser.ts';
import { GoDirectDatasource } from './releases-direct.ts';
import type { GithubTimestampSource } from './schema.ts';
import { VersionInfo } from './schema.ts';
import { GoVersionTimestampCache } from './timestamp-cache.ts';

/** TODO #42566 */
const goVersionRegex = regEx(/^\s*go\s+(?<version>[^\s]+)\s*$/);

const modRegex = regEx(/^(?<baseMod>.*?)(?:[./]v(?<majorVersion>\d+))?$/);

const versionTagRegex = regEx(/^v\d/);

/**
 * Modules with a major version of v2 or above which have no `go.mod` are reported by a Go proxy with a `+incompatible` suffix, which is absent from the tag they were published as.
 *
 * @see https://go.dev/ref/mod#non-module-compat
 */
const incompatibleSuffixRegex = regEx(/\+incompatible$/);

export function pseudoVersionToRelease(pseudoVersion: string): Release | null {
  const commit = parseVersionCommit(pseudoVersion);
  if (!commit) {
    return null;
  }

  return {
    version: pseudoVersion,
    newDigest: commit.revision,
    releaseTimestamp: asTimestamp(commit.timestamp),
  };
}

/**
 * A Go module which lives in a subdirectory of its repository is tagged with that subdirectory as a prefix, so `github.com/aws/aws-sdk-go-v2/service/s3` publishes `v1.2.3` as the tag `service/s3/v1.2.3`.
 *
 * @see https://go.dev/ref/mod#vcs-version
 *
 * Because we can't tell from the module path alone where the repository ends and the subdirectory begins, we try each candidate prefix - longest first - against the tags we actually found, in the same way as `filterByPrefix` does for direct lookups.
 */
export function getTagPrefix(goModule: string, tags: Iterable<string>): string {
  const tagNames = [...tags];

  for (const prefix of getTagPrefixCandidates(goModule)) {
    const isUsed = tagNames.some(
      (tag) =>
        tag.startsWith(prefix) &&
        versionTagRegex.test(tag.slice(prefix.length)),
    );
    if (isUsed) {
      return prefix;
    }
  }

  return '';
}

/**
 * The tag prefixes a module may use, longest first and ending with no prefix.
 */
function getTagPrefixCandidates(goModule: string): string[] {
  const nameParts = goModule
    .replace(regEx(/\/v\d+$/), '')
    .split('/')
    .slice(1);

  const candidates: string[] = [];
  while (nameParts.length) {
    candidates.push(`${nameParts.join('/')}/`);
    nameParts.shift();
  }
  candidates.push('');
  return candidates;
}

function getFoundNames(timestamps: Map<string, Timestamp | null>): string[] {
  return [...timestamps]
    .filter(([, timestamp]) => timestamp)
    .map(([name]) => name);
}

function isRecentRelease(release: Release, cutoff: DateTime): boolean {
  if (!release.releaseTimestamp) {
    return true;
  }

  return DateTime.fromISO(release.releaseTimestamp, { zone: 'utc' }) >= cutoff;
}

/**
 * The releases whose timestamp is refined with GitHub timestamps up front: the module's latest version, the highest version of each major version (which includes the highest version overall, as used to detect abandoned modules), any version committed within `githubRefinementDays`, and any version without a timestamp.
 *
 * Pseudo-versions are left out, as no tag can exist for them.
 */
function selectReleasesToRefine(
  releases: Release[],
  latestVersion: string | undefined,
): Release[] {
  const cutoff = DateTime.now().toUTC().minus({ days: githubRefinementDays });
  const tagged = releases.filter(({ version }) => !parseVersionCommit(version));

  const selected = new Set(
    tagged.filter(
      (release) =>
        release.version === latestVersion || isRecentRelease(release, cutoff),
    ),
  );

  const highestByMajor = new Map<number | null, Release>();
  for (const release of tagged) {
    if (!gomodVersioning.isVersion(release.version)) {
      continue;
    }

    const major = gomodVersioning.getMajor(release.version);
    const highest = highestByMajor.get(major);
    if (
      !highest ||
      gomodVersioning.isGreaterThan(release.version, highest.version)
    ) {
      highestByMajor.set(major, release);
    }
  }
  for (const release of highestByMajor.values()) {
    selected.add(release);
  }

  return tagged.filter((release) => selected.has(release));
}

export class GoProxyDatasource extends Datasource {
  static readonly id = 'go-proxy';

  constructor() {
    super(GoProxyDatasource.id);
  }

  readonly direct = new GoDirectDatasource();

  private readonly githubHttp = new GithubHttp(GithubReleasesDatasource.id);

  private async _getReleases(
    config: GetReleasesConfig,
  ): Promise<ReleaseResult | null> {
    const { packageName } = config;
    logger.trace(`goproxy.getReleases(${packageName})`);
    const goproxy = getGoEnv().GOPROXY ?? `${publicGoproxyUrl},direct`;
    if (goproxy === 'direct') {
      return this.getDirectReleases(config);
    }
    const proxyList = parseGoproxy(goproxy);
    const noproxy = parseNoproxy();

    let result: ReleaseResult | null = null;
    let servedByProxy = false;

    if (noproxy?.test(packageName)) {
      logger.debug(`Fetching ${packageName} via GONOPROXY match`);
      result = await this.getDirectReleases(config);
      return result;
    }

    for (const { url, fallback } of proxyList) {
      try {
        if (url === 'off') {
          break;
        } else if (url === 'direct') {
          result = await this.getDirectReleases(config);
          break;
        }

        const res = await this.getVersionsWithInfo(
          url,
          packageName,
          config.constraintsFiltering,
        );
        if (res.releases.length) {
          result = res;
          servedByProxy = true;
          break;
        }
      } catch (err) {
        const potentialHttpError =
          err instanceof ExternalHostError ? err.err : err;
        const canFallback =
          fallback === '|'
            ? true
            : isNotFound(potentialHttpError) || isGone(potentialHttpError);
        if (!canFallback) {
          logger.debug(
            { err },
            'Goproxy error: not falling back to other URLs provided with GOPROXY, rethrowing',
          );
          this.handleGenericErrors(err);
        }
        logger.debug(
          { err },
          'Goproxy error: trying next URL provided with GOPROXY',
        );
      }
    }

    if (result && !result.sourceUrl) {
      try {
        const datasource = await BaseGoDatasource.getDatasource(packageName);
        const sourceUrl = getSourceUrl(datasource);
        if (sourceUrl) {
          result.sourceUrl = sourceUrl;
        }
      } catch (err) {
        logger.trace({ err }, `Can't get datasource for ${packageName}`);
      }
    }

    if (result?.sourceUrl && servedByProxy) {
      await this.addGithubTimestamps(
        packageName,
        result.sourceUrl,
        result.releases,
        result.tags?.latest,
      );
    }

    return result;
  }

  /**
   * Looks up a module directly from its source, or from the module proxy its `go-import` meta tag advertises with the `mod` VCS, as with private Buf Schema Registries.
   */
  private async getDirectReleases(
    config: GetReleasesConfig,
  ): Promise<ReleaseResult | null> {
    const { packageName } = config;

    const source = await BaseGoDatasource.getDatasource(packageName);
    if (!source) {
      const modProxyUrl = await BaseGoDatasource.getModProxyUrl(packageName);
      if (modProxyUrl) {
        logger.debug(
          `Fetching ${packageName} via go-import mod proxy ${modProxyUrl}`,
        );
        const res = await this.getVersionsWithInfo(
          modProxyUrl,
          packageName,
          config.constraintsFiltering,
        );
        return res.releases.length ? res : null;
      }
    }

    return this.direct.getReleases(config);
  }

  /**
   * A Go proxy reports the commit time of the tagged commit as a version's `Time`, which can be much earlier than the point at which that version was released.
   *
   * When the module is hosted on GitHub, a GitHub Release's publication time, or - if there's no Release - the git tag's own creation time (distinct from the commit time for an annotated tag), is a better indicator of when the version became available. A Release is preferred over a tag when both exist for the same version.
   *
   * Only the tags and Releases of the versions which `selectReleasesToRefine` picks are looked up by name, as listing all tags and Releases of a large repository takes up to 100 GraphQL queries each. `postprocessRelease` refines the timestamps of other versions when lookup uses them.
   */
  async addGithubTimestamps(
    packageName: string,
    sourceUrl: string,
    releases: Release[],
    latestVersion?: string,
  ): Promise<void> {
    const repository = getGithubRepository(sourceUrl);
    if (!repository) {
      return;
    }

    const isPublic = isPublicGoPackage(packageName);
    const selected = selectReleasesToRefine(releases, latestVersion);
    const requests = getTagPrefixCandidates(packageName).flatMap((prefix) =>
      selected.map((release) => ({
        name: `${prefix}${release.version.replace(incompatibleSuffixRegex, '')}`,
        proxyTimestamp: release.releaseTimestamp,
      })),
    );
    const timestamps = await getGithubTimestamps(
      this.githubHttp,
      repository,
      requests,
      isPublic,
    );

    const foundNames = getFoundNames(timestamps);
    const tagPrefix = getTagPrefix(packageName, foundNames);
    const source: GithubTimestampSource = foundNames.length
      ? { ...repository, tagPrefix }
      : repository;
    await storeGithubSource(packageName, source, isPublic);

    for (const release of selected) {
      const version = release.version.replace(incompatibleSuffixRegex, '');
      const timestamp = timestamps.get(`${tagPrefix}${version}`);
      if (timestamp && isLaterTimestamp(timestamp, release.releaseTimestamp)) {
        release.releaseTimestamp = timestamp;
      }
    }
  }

  /**
   * Refines the timestamp of a release which lookup is about to use, in the same way as `addGithubTimestamps`, for modules which a Go proxy served from GitHub.
   *
   * Never rejects a release: on any failure, the release is returned unchanged.
   */
  override async postprocessRelease(
    { packageName }: PostprocessReleaseConfig,
    release: Release,
  ): Promise<PostprocessReleaseResult> {
    try {
      return await this.refineReleaseTimestamp(packageName, release);
    } catch (err) {
      logger.debug(
        { err },
        `Go: failed to refine the timestamp of ${packageName}@${release.version}`,
      );
      return release;
    }
  }

  private async refineReleaseTimestamp(
    goModule: string,
    release: Release,
  ): Promise<Release> {
    if (parseVersionCommit(release.version)) {
      return release;
    }

    const source = await getGithubSource(goModule);
    if (!source) {
      return release;
    }

    const { tagPrefix: knownTagPrefix, ...repository } = source;
    const version = release.version.replace(incompatibleSuffixRegex, '');
    const prefixes = isString(knownTagPrefix)
      ? [knownTagPrefix]
      : getTagPrefixCandidates(goModule);
    const timestamps = await getGithubTimestamps(
      this.githubHttp,
      repository,
      prefixes.map((prefix) => ({
        name: `${prefix}${version}`,
        proxyTimestamp: release.releaseTimestamp,
      })),
      isPublicGoPackage(goModule),
    );

    const tagPrefix =
      knownTagPrefix ?? getTagPrefix(goModule, getFoundNames(timestamps));
    const timestamp = timestamps.get(`${tagPrefix}${version}`);
    if (!timestamp || !isLaterTimestamp(timestamp, release.releaseTimestamp)) {
      return release;
    }

    return { ...release, releaseTimestamp: timestamp };
  }

  getReleases(config: GetReleasesConfig): Promise<ReleaseResult | null> {
    return withCache(
      {
        namespace: `datasource-${GoProxyDatasource.id}`,
        key: GoProxyDatasource.getCacheKey(config),
        public: isPublicGoPackage(config.packageName),
        fallback: true,
      },
      () => this._getReleases(config),
    );
  }

  /**
   * Avoid ambiguity when serving from case-insensitive file systems.
   *
   * @see https://golang.org/ref/mod#goproxy-protocol
   */
  encodeCase(input: string): string {
    return input.replace(regEx(/(?:[A-Z])/g), (x) => `!${x.toLowerCase()}`);
  }

  async listVersions(baseUrl: string, packageName: string): Promise<Release[]> {
    const url = joinUrlParts(
      baseUrl,
      this.encodeCase(packageName),
      '@v',
      'list',
    );
    const { body } = await this.http.getText(url);
    return filterMap(body.split(newlineRegex), (str) => {
      if (!isNonEmptyStringAndNotWhitespace(str)) {
        return null;
      }

      const [version, timestamp] = str.trim().split(regEx(/\s+/));
      const release: Release = pseudoVersionToRelease(version) ?? { version };

      const releaseTimestamp = asTimestamp(timestamp);
      if (releaseTimestamp) {
        release.releaseTimestamp = releaseTimestamp;
      }

      return release;
    });
  }

  async versionInfo(
    baseUrl: string,
    packageName: string,
    version: string,
  ): Promise<Release> {
    const url = joinUrlParts(
      baseUrl,
      this.encodeCase(packageName),
      '@v',
      `${version}.info`,
    );
    const res = await this.http.getJson(url, VersionInfo);

    const result: Release = {
      version: res.body.Version,
    };

    const releaseTimestamp = asTimestamp(res.body.Time);
    if (releaseTimestamp) {
      result.releaseTimestamp = releaseTimestamp;
    }

    return result;
  }

  /**
   * Retrieve the `go` directive for a given Go Module.
   *
   * NOTE that this means the `go` directive, not the `toolchain` directive.
   */
  async retrieveGoDirectiveForModule(
    baseUrl: string,
    packageName: string,
    version: string,
  ): Promise<string | undefined> {
    return withCache(
      {
        namespace: `datasource-${GoProxyDatasource.id}`,
        key: GoProxyDatasource.getVersionedCacheKey(packageName, version),
        // a module's `go.mod` should /never/ change after it's published. If going via the Go Proxy and the Go Checksum Database, a change in this value will result in build failures.
        ttlMinutes: 100 * 24 * 60,
        public: isPublicGoPackage(packageName),
      },
      () => this._retrieveGoDirectiveForModule(baseUrl, packageName, version),
    );
  }

  async _retrieveGoDirectiveForModule(
    baseUrl: string,
    packageName: string,
    version: string,
  ): Promise<string | undefined> {
    const url = joinUrlParts(
      baseUrl,
      this.encodeCase(packageName),
      '@v',
      `${version}.mod`,
    );
    const res = await this.http.getText(url);

    let goDirective: string | undefined = undefined;

    for (const line of res.body.split('\n')) {
      const goVersionMatches = goVersionRegex.exec(line)?.groups;
      if (goVersionMatches) {
        goDirective = goVersionMatches.version;
        break;
      }
    }

    if (!goDirective) {
      return goDirective;
    }

    // always return it in full SemVer format, which can then be matched on using `semver` or `semver-coerced`
    const parts = goDirective.split('.');
    if (parts.length === 1) {
      return `${parts[0]}.0.0`;
    }
    if (parts.length === 2) {
      return `${parts[0]}.${parts[1]}.0`;
    }
    return `${parts[0]}.${parts[1]}.${parts[2]}`;
  }

  async getLatestVersion(
    baseUrl: string,
    packageName: string,
  ): Promise<{ version: string; sourceUrl?: string } | null> {
    try {
      const url = joinUrlParts(
        baseUrl,
        this.encodeCase(packageName),
        '@latest',
      );
      const res = await this.http.getJson(url, VersionInfo);
      const { Version: version, Origin: origin } = res.body;
      // Extract sourceUrl from GOPROXY Origin when present, avoiding go-get to
      // vanity hosts (https://github.com/renovatebot/renovate/discussions/44898)
      const sourceUrl =
        origin?.VCS === 'git' && isNonEmptyString(origin.URL)
          ? origin.URL.replace(regEx(/\.git$/), '')
          : undefined;
      return { version, sourceUrl };
    } catch (err) {
      logger.trace({ err }, 'Failed to get latest version');
      return null;
    }
  }

  async getVersionsWithInfo(
    baseUrl: string,
    packageName: string,
    constraintsFiltering: ConstraintsFilter | undefined,
  ): Promise<ReleaseResult> {
    const isGopkgin = packageName.startsWith('gopkg.in/');
    const majorSuffixSeparator = isGopkgin ? '.' : '/';
    const modParts = packageName.match(modRegex)?.groups;
    /* v8 ignore start: defensive - modRegex matches any non-empty package name, so baseMod is always set */
    const baseMod = modParts?.baseMod ?? packageName;
    /* v8 ignore stop */
    const packageMajor = parseInt(modParts?.majorVersion ?? '0', 10);

    const result: ReleaseResult = { releases: [] };
    for (let major = packageMajor; ; major += 1) {
      let pkg = `${baseMod}${majorSuffixSeparator}v${major}`;
      if (!isGopkgin && major < 2) {
        pkg = baseMod;
        major += 1; // v0 and v1 are the same module
      }

      let releases: Release[] = [];

      try {
        const res = await this.listVersions(baseUrl, pkg);

        // Artifactory returns all versions in any major (past and future),
        // so starting from v2, we filter them in order to avoid the infinite loop
        const filteredReleases = res.filter(({ version }) => {
          if (major < 2) {
            return true;
          }

          return (
            version.split(regEx(/[^\d]+/)).find(isTruthy) === major.toString()
          );
        });

        const timestamps = await GoVersionTimestampCache.init(baseUrl, pkg);

        releases = await p.map(filteredReleases, async (versionInfo) => {
          const { version, newDigest, releaseTimestamp } = versionInfo;

          if (releaseTimestamp) {
            return { version, newDigest, releaseTimestamp };
          }

          const cachedTimestamp = timestamps.get(version);
          if (cachedTimestamp) {
            return { version, releaseTimestamp: cachedTimestamp };
          }

          try {
            const release = await this.versionInfo(baseUrl, pkg, version);
            if (release.releaseTimestamp) {
              timestamps.set(version, release.releaseTimestamp);
            }
            return release;
          } catch (err) {
            logger.trace({ err }, `Can't obtain data from ${baseUrl}`);
            return { version };
          }
        });

        await timestamps.save();

        if (constraintsFiltering === 'strict') {
          releases = await p.map(releases, async (rel) => {
            try {
              const goDirective = await this.retrieveGoDirectiveForModule(
                baseUrl,
                pkg,
                rel.version,
              );
              if (goDirective) {
                rel.constraints ??= {};
                rel.constraints['%goMod'] ??= [];
                rel.constraints['%goMod'].push(goDirective);
              }
            } catch (err) {
              logger.trace(
                { err },
                `Can't obtain \`go\` directive from ${baseUrl}`,
              );
            }

            return rel;
          });
        }

        result.releases.push(...releases);
      } catch (err) {
        const potentialHttpError =
          err instanceof ExternalHostError ? err.err : err;
        const isNotFoundOrForbidden =
          isNotFound(potentialHttpError) || isForbidden(potentialHttpError);
        if (
          potentialHttpError instanceof HttpError &&
          isNotFoundOrForbidden &&
          major !== packageMajor
        ) {
          break;
        }

        throw err;
      }

      const latest = await this.getLatestVersion(baseUrl, pkg);
      if (latest) {
        const { version: latestVersion, sourceUrl } = latest;
        result.tags ??= {};
        result.tags.latest ??= latestVersion;
        if (goVersioning.isGreaterThan(latestVersion, result.tags.latest)) {
          result.tags.latest = latestVersion;
        }
        if (sourceUrl) {
          result.sourceUrl ??= sourceUrl;
        }
        if (!result.releases.length) {
          const releaseFromLatest = pseudoVersionToRelease(latestVersion);
          // v8 ignore else -- needs an empty version list plus a non-pseudo latest
          if (releaseFromLatest) {
            result.releases.push(releaseFromLatest);
          }
        }
      }

      if (!releases.length) {
        break;
      }
    }

    return result;
  }

  static getCacheKey({
    packageName,
    constraintsFiltering,
  }: GetReleasesConfig): string {
    const goproxy = getGoEnv().GOPROXY;
    const noproxy = parseNoproxy();
    const constraintsFilteringKey =
      constraintsFiltering === 'none' ? '' : constraintsFiltering;
    return buildCacheKey(
      'getReleases',
      packageName,
      goproxy,
      noproxy?.toString(),
      constraintsFilteringKey,
    );
  }

  static getVersionedCacheKey(packageName: string, version: string): string {
    const goproxy = getGoEnv().GOPROXY;
    const noproxy = parseNoproxy();
    return buildCacheKey(
      'goDirective',
      packageName,
      version,
      goproxy,
      noproxy?.toString(),
    );
  }
}
