import {
  isNonEmptyString,
  isNonEmptyStringAndNotWhitespace,
  isTruthy,
} from '@sindresorhus/is';
import type { ConstraintsFilter } from '../../../config/types.ts';
import { logger } from '../../../logger/index.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { detectPlatform } from '../../../util/common.ts';
import { filterMap } from '../../../util/filter-map.ts';
import {
  queryReleases,
  queryTags,
} from '../../../util/github/graphql/index.ts';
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
import {
  getSourceUrl,
  getSubmoduleTagPrefix,
  isPublicGoPackage,
  trimMajorVersionSuffix,
} from './common.ts';
import { getGoEnv, publicGoproxyUrl } from './env.ts';
import { parseGoproxy, parseNoproxy } from './goproxy-parser.ts';
import { GoDirectDatasource } from './releases-direct.ts';
import { VersionInfo } from './schema.ts';
import { GoVersionTimestampCache } from './timestamp-cache.ts';
import type { GoproxyItem } from './types.ts';

/** TODO #42566 */
const goVersionRegex = regEx(/^\s*go\s+(?<version>[^\s]+)\s*$/);

const modRegex = regEx(/^(?<baseMod>.*?)(?:[./]v(?<majorVersion>\d+))?$/);

const versionTagRegex = regEx(/^v\d/);

const gopkginMajorRegex = regEx(/\.v(?<digits>\d*)(?<unstable>-unstable)?$/);

const majorSuffixRegex = regEx(/\/v(?<major>[\d.]+)$/);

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
  const nameParts = trimMajorVersionSuffix(goModule).split('/').slice(1);
  const tagNames = [...tags];

  while (nameParts.length) {
    const prefix = `${nameParts.join('/')}/`;

    const isUsed = tagNames.some(
      (tag) =>
        tag.startsWith(prefix) &&
        versionTagRegex.test(tag.slice(prefix.length)),
    );
    if (isUsed) {
      return prefix;
    }

    nameParts.shift();
  }

  return '';
}

/**
 * Whether `path` can be the path of a module, by its major version suffix.
 *
 * @see https://github.com/golang/go/blob/0ef6ddc5c60e2bf2c5fdd01610d67263419df5aa/src/cmd/vendor/golang.org/x/mod/module/module.go#L530-L581
 */
function hasValidMajorVersionSuffix(path: string): boolean {
  if (path.startsWith('gopkg.in/')) {
    const match = gopkginMajorRegex.exec(path);
    if (!match?.groups) {
      return false;
    }
    const { digits, unstable = '' } = match.groups;
    if (digits === '0') {
      return unstable === '';
    }
    if (digits === '') {
      return unstable !== '';
    }
    return !digits.startsWith('0');
  }

  const major = majorSuffixRegex.exec(path)?.groups?.major;
  if (major === undefined) {
    return true;
  }
  return !major.includes('.') && !major.startsWith('0') && major !== '1';
}

/**
 * Returns the prefixes of a package path which could be the path of the module that provides it, longest first, as `go install` chooses its candidate modules.
 * The package path itself is not included.
 *
 * @see https://github.com/golang/go/blob/0ef6ddc5c60e2bf2c5fdd01610d67263419df5aa/src/cmd/go/internal/modload/query.go#L838-L866
 */
export function getModulePathCandidates(packagePath: string): string[] {
  const elements = packagePath.split('/');
  const prefixes: string[] = [];
  for (let length = elements.length - 1; length > 0; length -= 1) {
    prefixes.push(elements.slice(0, length).join('/'));
  }
  return prefixes.filter(hasValidMajorVersionSuffix);
}

interface ProxyLookup {
  result: ReleaseResult | null;
  servedByProxy: boolean;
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

    if (noproxy?.test(packageName)) {
      logger.debug(`Fetching ${packageName} via GONOPROXY match`);
      return this.getDirectReleases(config);
    }

    let result: ReleaseResult | null = null;
    let servedByProxy = false;
    let modulePath = packageName;

    // A package path is not a module path, so if nothing finds it, ask the
    // proxies for each module that could provide it.
    const paths = config.isGoPackagePath
      ? [packageName, ...getModulePathCandidates(packageName)]
      : [packageName];
    for (const [index, path] of paths.entries()) {
      const lookup = await this.queryProxies(
        { ...config, packageName: path },
        proxyList,
        index > 0,
      );
      // A candidate module is only ever found with versions, while the path
      // itself can be found without any, which is kept if no candidate has some.
      if (index === 0 || lookup.result) {
        ({ result, servedByProxy } = lookup);
        modulePath = path;
      }
      if (result?.releases.length) {
        break;
      }
    }

    if (result && !result.sourceUrl) {
      try {
        const datasource = await BaseGoDatasource.getDatasource(modulePath);
        const sourceUrl = getSourceUrl(datasource);
        if (sourceUrl) {
          result.sourceUrl = sourceUrl;
        }
      } catch (err) {
        logger.trace({ err }, `Can't get datasource for ${modulePath}`);
      }
    }

    if (result?.sourceUrl && servedByProxy) {
      await this.addGithubTimestamps(
        modulePath,
        result.sourceUrl,
        result.releases,
      );
    }

    return result;
  }

  /**
   * Asks each entry of `GOPROXY` in turn for the versions of `config.packageName`, moving on past an entry as the entry's separator allows.
   * For a Go package path, the first proxy error other than not found fails the lookup unless a later proxy finds versions or a `direct` entry is reached, which discards it; an error from `direct` is ignored, as for a module path.
   * For a candidate module of a package path, it stops at a `direct` entry, keeping any proxy error, and returns only the module's own major version.
   */
  private async queryProxies(
    config: GetReleasesConfig,
    proxyList: GoproxyItem[],
    isModuleCandidate = false,
  ): Promise<ProxyLookup> {
    let proxyError: Error | undefined;
    for (const { url, fallback } of proxyList) {
      try {
        const skipsDirect = url === 'direct' && isModuleCandidate;
        if (url === 'off' || skipsDirect) {
          break;
        } else if (url === 'direct') {
          proxyError = undefined;
          const result = await this.getDirectReleases(config);
          return { result, servedByProxy: false };
        }

        const res = await this.getVersionsWithInfo(
          url,
          config.packageName,
          config.constraintsFiltering,
          !isModuleCandidate,
        );
        if (res.releases.length) {
          return { result: res, servedByProxy: true };
        }
      } catch (err) {
        const potentialHttpError =
          err instanceof ExternalHostError ? err.err : err;
        const isNotFoundError =
          isNotFound(potentialHttpError) || isGone(potentialHttpError);
        const canFallback = fallback === '|' || isNotFoundError;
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
        if (!isNotFoundError && url !== 'direct') {
          proxyError ??= err;
        }
      }
    }

    if (config.isGoPackagePath && proxyError) {
      logger.debug(
        { err: proxyError },
        'Goproxy error: not looking up a shorter candidate module, rethrowing',
      );
      this.handleGenericErrors(proxyError);
    }

    return { result: null, servedByProxy: false };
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
   */
  async addGithubTimestamps(
    packageName: string,
    sourceUrl: string,
    releases: Release[],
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

    // For a Go module in a subdirectory of its repo (e.g.
    // github.com/aws/aws-sdk-go-v2/config), the versions are tagged with the
    // subdirectory as a prefix (`config/v1.2.3`). Forward that prefix to the
    // GitHub refs query so it is filtered server-side via `refs(query: ...)`.
    // This is a pure optimization - it returns the same tags without GitHub
    // traversing the whole (possibly very large) tag set, which otherwise times
    // out with a 502 on monorepos such as aws-sdk-go-v2 (tens of thousands of
    // tags). The root
    // module has no sub-path, so no filter is set and the query is unchanged.
    const refQuery = getSubmoduleTagPrefix(
      packageName,
      `${parsedUrl.host}${parsedUrl.pathname}`,
    );

    const githubConfig = {
      packageName: repository,
      registryUrl: parsedUrl.origin,
      ...(refQuery ? { refQuery } : {}),
    };

    const [githubTags, githubReleases] = await Promise.all([
      queryTags(githubConfig, this.githubHttp).catch((err) => {
        logger.debug(
          { err, packageName },
          'Error fetching GitHub Tags for Go module',
        );
        return [];
      }),
      queryReleases(
        { packageName: repository, registryUrl: parsedUrl.origin },
        this.githubHttp,
      ).catch((err) => {
        logger.debug(
          { err, packageName },
          'Error fetching GitHub Releases for Go module',
        );
        return [];
      }),
    ]);

    const timestamps = new Map<string, Timestamp>();
    for (const { version, releaseTimestamp } of githubTags) {
      timestamps.set(version, releaseTimestamp);
    }
    for (const { version, releaseTimestamp } of githubReleases) {
      timestamps.set(version, releaseTimestamp);
    }

    const tagPrefix = getTagPrefix(packageName, timestamps.keys());
    for (const release of releases) {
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
    otherMajors = true,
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

      if (!releases.length || !otherMajors) {
        break;
      }
    }

    return result;
  }

  static getCacheKey({
    packageName,
    constraintsFiltering,
    isGoPackagePath,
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
      ...(isGoPackagePath ? ['package-path'] : []),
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
