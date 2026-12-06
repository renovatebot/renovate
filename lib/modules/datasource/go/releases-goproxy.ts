import {
  isNonEmptyString,
  isNonEmptyStringAndNotWhitespace,
  isTruthy,
} from '@sindresorhus/is';
import { DateTime } from 'luxon';
import type { ConstraintsFilter } from '../../../config/types.ts';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { detectPlatform } from '../../../util/common.ts';
import { filterMap } from '../../../util/filter-map.ts';
import { queryTagsAndReleasesByName } from '../../../util/github/graphql/index.ts';
import type { GithubTagsAndReleases } from '../../../util/github/graphql/query-by-name.ts';
import { GithubHttp } from '../../../util/http/github.ts';
import { HttpError } from '../../../util/http/index.ts';
import { isForbidden, isGone, isNotFound } from '../../../util/http/status.ts';
import * as p from '../../../util/promises.ts';
import { newlineRegex, regEx } from '../../../util/regex.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import {
  joinUrlParts,
  parseUrl,
  trimLeadingSlash,
  trimTrailingSlash,
} from '../../../util/url.ts';
import goVersioning from '../../versioning/go-mod-directive/index.ts';
import { parseVersionCommit } from '../../versioning/gomod/index.ts';
import { Datasource } from '../datasource.ts';
import { GithubReleasesDatasource } from '../github-releases/index.ts';
import type { GetReleasesConfig, Release, ReleaseResult } from '../types.ts';
import { BaseGoDatasource } from './base.ts';
import { getSourceUrl, isPublicGoPackage } from './common.ts';
import { getGoEnv, publicGoproxyUrl } from './env.ts';
import { parseGoproxy, parseNoproxy } from './goproxy-parser.ts';
import { GoDirectDatasource } from './releases-direct.ts';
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

/**
 * How long after its commit a version's GitHub tag and Release are looked up, to refine its timestamp.
 */
const githubRefinementDays = 90;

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

/**
 * Whether a release's timestamp may still matter, such as for `minimumReleaseAge`: the module's latest version, any version committed within `githubRefinementDays`, and any version without a timestamp.
 */
function isRecentRelease(
  release: Release,
  latestVersion: string | undefined,
  cutoff: DateTime,
): boolean {
  if (release.version === latestVersion || !release.releaseTimestamp) {
    return true;
  }

  return DateTime.fromISO(release.releaseTimestamp, { zone: 'utc' }) >= cutoff;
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
   * Only the tags and Releases of versions whose timestamp may still matter are looked up by name, as listing all tags and Releases of a large repository takes up to 100 GraphQL queries each.
   */
  async addGithubTimestamps(
    packageName: string,
    sourceUrl: string,
    releases: Release[],
    latestVersion?: string,
  ): Promise<void> {
    if (detectPlatform(sourceUrl) !== 'github') {
      return;
    }

    const parsedUrl = parseUrl(sourceUrl);
    /* v8 ignore next -- detectPlatform only returns a platform for parseable URLs */
    if (!parsedUrl) {
      return;
    }

    const repository = trimTrailingSlash(
      trimLeadingSlash(parsedUrl.pathname),
    ).replace(regEx(/\.git$/), '');
    const githubConfig = {
      packageName: repository,
      registryUrl: parsedUrl.origin,
    };

    const cutoff = DateTime.now().toUTC().minus({ days: githubRefinementDays });
    const recentReleases = releases.filter((release) =>
      isRecentRelease(release, latestVersion, cutoff),
    );
    if (!recentReleases.length) {
      return;
    }

    const versions = recentReleases.map(({ version }) =>
      version.replace(incompatibleSuffixRegex, ''),
    );
    const tagNames = getTagPrefixCandidates(packageName).flatMap((prefix) =>
      versions.map((version) => `${prefix}${version}`),
    );

    let github: GithubTagsAndReleases;
    try {
      github = await queryTagsAndReleasesByName(
        githubConfig,
        this.githubHttp,
        tagNames,
      );
    } catch (err) {
      logger.debug(
        { err, packageName },
        'Error fetching GitHub Tags and Releases for Go module',
      );
      return;
    }

    const timestamps = new Map<string, Timestamp>();
    for (const { version, releaseTimestamp } of github.tags) {
      timestamps.set(version, releaseTimestamp);
    }
    for (const { version, releaseTimestamp } of github.releases) {
      timestamps.set(version, releaseTimestamp);
    }

    const tagPrefix = getTagPrefix(packageName, timestamps.keys());
    for (const release of recentReleases) {
      const version = release.version.replace(incompatibleSuffixRegex, '');
      const releaseTimestamp = timestamps.get(`${tagPrefix}${version}`);
      if (!releaseTimestamp) {
        continue;
      }

      if (
        !release.releaseTimestamp ||
        releaseTimestamp > release.releaseTimestamp
      ) {
        release.releaseTimestamp = releaseTimestamp;
      }
    }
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
