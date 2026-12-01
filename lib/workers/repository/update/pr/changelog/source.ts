import {
  isEmptyArray,
  isFalsy,
  isNonEmptyString,
  isNullOrUndefined,
  isTruthy,
} from '@sindresorhus/is';
import { PLATFORM_FAMILIES } from '../../../../../constants/index.ts';
import { instrument } from '../../../../../instrumentation/index.ts';
import { logger } from '../../../../../logger/index.ts';
import { getPkgReleases } from '../../../../../modules/datasource/index.ts';
import type { Release } from '../../../../../modules/datasource/types.ts';
import * as allVersioning from '../../../../../modules/versioning/index.ts';
import { coerceArray } from '../../../../../util/array.ts';
import * as memCache from '../../../../../util/cache/memory/index.ts';
import * as packageCache from '../../../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../../../util/cache/package/key.ts';
import type { PackageCacheNamespace } from '../../../../../util/cache/package/types.ts';
import { memoize } from '../../../../../util/memoize.ts';
import { regEx } from '../../../../../util/regex.ts';
import {
  isHttpUrl,
  joinUrlParts,
  parseUrl,
  trimSlashes,
} from '../../../../../util/url.ts';
import type { BranchUpgradeConfig } from '../../../../types.ts';
import { slugifyUrl } from './common.ts';
import { addReleaseNotes } from './release-notes.ts';
import { getInRangeReleases } from './releases.ts';
import type {
  ChangeLogError,
  ChangeLogFile,
  ChangeLogNotes,
  ChangeLogPlatform,
  ChangeLogProject,
  ChangeLogRelease,
  ChangeLogResult,
} from './types.ts';

// Number of dot-separated segments, used as a proxy for how precise a tag is,
// e.g. `v7` (0) < `v7.0` (1) < `v7.0.0` (2).
function tagPrecision(tag: string): number {
  return tag.split('.').length - 1;
}

interface TagIndexEntry {
  tag: string;
  stripped: string;
  position: number;
  precision: number;
}

/**
 * The tags of a repository with their release prefix stripped and validated
 * once, so that finding the tag of a release does not parse every tag again.
 */
interface TagIndex {
  releaseRegexPrefix: string;
  prefixedTags: string[];
  entries: TagIndexEntry[];
  byName: Map<string, TagIndexEntry[]>;
}

function buildTagIndex(
  versioningApi: allVersioning.VersioningApi,
  packageName: string,
  depName: string,
  tags: string[],
): TagIndex {
  const releaseRegexPrefix = `^(?:${packageName}|${depName}|release)[@_-]v?`;
  const regex = regEx(releaseRegexPrefix);
  const prefixedTags: string[] = [];
  const entries: TagIndexEntry[] = [];
  const byName = new Map<string, TagIndexEntry[]>();
  for (const [position, tag] of tags.entries()) {
    const stripped = tag.replace(regex, '');
    // The prefix always consumes the separator, so only prefixed tags change
    if (stripped !== tag) {
      prefixedTags.push(tag);
    }
    if (!versioningApi.isVersion(stripped)) {
      continue;
    }
    const entry = { tag, stripped, position, precision: tagPrecision(tag) };
    entries.push(entry);
    const named = byName.get(stripped);
    if (named) {
      named.push(entry);
    } else {
      byName.set(stripped, [entry]);
    }
  }
  return { releaseRegexPrefix, prefixedTags, entries, byName };
}

// Some versioning schemes (e.g. `github-actions`) treat a floating tag like
// `v7` as equal to a precise one like `v7.0.0` via coercion, so more than one
// tag can match the same release. Prefer the most precise tag (most
// dot-separated segments), else keep the first match found.
function mostPreciseTag(candidates: string[]): string | undefined {
  if (!candidates.length) {
    return undefined;
  }
  return candidates.reduce((mostPrecise, candidate) =>
    tagPrecision(candidate) > tagPrecision(mostPrecise)
      ? candidate
      : mostPrecise,
  );
}

export abstract class ChangeLogSource {
  private readonly cacheNamespace: PackageCacheNamespace;
  protected readonly platform: ChangeLogPlatform;
  private readonly family: (typeof PLATFORM_FAMILIES)[ChangeLogPlatform];

  constructor(platform: ChangeLogPlatform) {
    this.platform = platform;
    this.family = PLATFORM_FAMILIES[platform];
    this.cacheNamespace = `changelog-${platform}-release`;
  }

  abstract getCompareURL(
    baseUrl: string,
    repository: string,
    prevHead: string,
    nextHead: string,
  ): string;

  getAPIBaseUrl(config: BranchUpgradeConfig): string {
    return this.family.apiBaseUrl?.(this.getBaseUrl(config)) ?? '';
  }

  /**
   * Fetch the repository's changelog markdown file, if it has one.
   */
  abstract getReleaseNotesMd(
    repository: string,
    apiBaseUrl: string,
    sourceDirectory?: string,
  ): Promise<ChangeLogFile | null>;

  /**
   * Fetch the platform's list of releases for the project. Platforms without a
   * releases API keep this default.
   */
  getReleaseList(
    _project: ChangeLogProject,
    _release: ChangeLogRelease,
  ): Promise<ChangeLogNotes[]> {
    logger.trace(`${this.platform}: release lists are not supported`);
    return Promise.resolve([]);
  }

  async getAllTags(endpoint: string, repository: string): Promise<string[]> {
    const tags = (
      await getPkgReleases({
        registryUrls: [endpoint],
        datasource: this.family.tagsDatasource,
        packageName: repository,
        versioning:
          'regex:(?<major>\\d+)(\\.(?<minor>\\d+))?(\\.(?<patch>\\d+))?',
      })
    )?.releases;

    if (isNullOrUndefined(tags) || isEmptyArray(tags)) {
      logger.debug(
        `No ${this.family.tagsDatasource} tags found for repository: ${repository}`,
      );

      return [];
    }

    return tags.map(({ version }) => version);
  }

  public async getChangeLogJSON(
    config: BranchUpgradeConfig,
  ): Promise<ChangeLogResult | null> {
    return await instrument(
      `source.getChangeLogJSON(${this.platform})`,
      async () => {
        logger.trace(`getChangeLogJSON for ${this.platform}`);

        const versioning = config.versioning!;
        const currentVersion = config.currentVersion!;
        const newVersion = config.newVersion!;
        const sourceUrl = config.sourceUrl!;
        const packageName = config.packageName!;
        const depName = config.depName!;
        const sourceDirectory = config.sourceDirectory;
        const versioningApi = allVersioning.get(versioning);

        if (this.shouldSkipPackage(config)) {
          return null;
        }

        const baseUrl = this.getBaseUrl(config);
        const apiBaseUrl = this.getAPIBaseUrl(config);
        const repository = this.getRepositoryFromUrl(config);

        const tokenResponse = this.hasValidToken(config);
        if (!tokenResponse.isValid) {
          if (tokenResponse.error) {
            return {
              error: tokenResponse.error,
            };
          }
          return null;
        }

        if (isFalsy(this.hasValidRepository(repository))) {
          logger.debug(`Invalid ${this.platform} URL found: ${sourceUrl}`);
          return null;
        }

        let releases: Release[] | null | undefined = config.releases;
        if (isNullOrUndefined(releases)) {
          releases = await getInRangeReleases(config);
        }
        // v8 ignore next -- `getInRangeReleases` only returns null on paths it already ignores
        if (!releases?.length) {
          logger.debug('No releases');
          return null;
        }
        // This extra filter/sort should not be necessary, but better safe than sorry
        const validReleases = [...releases]
          .filter((release) => versioningApi.isVersion(release.version))
          .sort((a, b) => versioningApi.sortVersions(a.version, b.version))
          // Drop versions equal under this versioning, e.g. the Docker tags
          // `3.7.12` and `v3.7.12`, else their notes are rendered twice
          .filter(
            (release, index, sorted) =>
              index === sorted.length - 1 ||
              !versioningApi.equals(release.version, sorted[index + 1].version),
          );

        if (validReleases.length < 2) {
          logger.debug(
            `Not enough valid releases for dep ${depName} (${packageName})`,
          );
          return null;
        }

        const changelogReleases: ChangeLogRelease[] = [];

        // Check if `v` belongs to the range (currentVersion, newVersion]
        function inRange(v: string): boolean {
          return (
            versioningApi.isGreaterThan(v, currentVersion) &&
            !versioningApi.isGreaterThan(v, newVersion)
          );
        }

        const getTagIndex = memoize(() =>
          this.getTagIndex(
            apiBaseUrl,
            repository,
            versioning,
            versioningApi,
            packageName,
            depName,
          ),
        );
        // Fetch releases newest-first, matching the order they're shown in the PR body.
        for (let i = validReleases.length - 1; i >= 1; i -= 1) {
          const prev = validReleases[i - 1];
          const next = validReleases[i];
          if (!inRange(next.version)) {
            continue;
          }
          let release = await packageCache.get(
            this.cacheNamespace,
            this.getCacheKey(
              sourceUrl,
              packageName,
              prev.version,
              next.version,
            ),
          );
          if (!release) {
            release = {
              version: next.version,
              date: next.releaseTimestamp,
              gitRef: next.gitRef,
              // put empty changes so that existing templates won't break
              changes: [],
              compare: {},
            };
            const tagIndex = await getTagIndex();
            const prevHead = this.getRef(versioningApi, prev, tagIndex);
            const nextHead = this.getRef(versioningApi, next, tagIndex);
            if (isNonEmptyString(prevHead) && isNonEmptyString(nextHead)) {
              release.compare.url = this.getCompareURL(
                baseUrl,
                repository,
                prevHead,
                nextHead,
              );
            }
            const cacheMinutes = 55;
            await packageCache.set(
              this.cacheNamespace,
              this.getCacheKey(
                sourceUrl,
                packageName,
                prev.version,
                next.version,
              ),
              release,
              cacheMinutes,
            );
          }
          changelogReleases.push(release);
        }

        let res: ChangeLogResult | null = {
          project: {
            apiBaseUrl,
            baseUrl,
            type: this.platform,
            repository,
            sourceUrl,
            sourceDirectory,
            packageName,
            depName,
          },
          versions: changelogReleases,
        };

        res = await addReleaseNotes(res, config, this);

        return res;
      },
    );
  }

  private async getTagIndex(
    apiBaseUrl: string,
    repository: string,
    versioning: string,
    versioningApi: allVersioning.VersioningApi,
    packageName: string,
    depName: string,
  ): Promise<TagIndex> {
    const cacheKey = buildCacheKey(
      'changelog-tag-index',
      this.platform,
      apiBaseUrl,
      repository,
      versioning,
      packageName,
      depName,
    );
    const cached = memCache.get<Promise<TagIndex> | undefined>(cacheKey);
    if (cached) {
      return await cached;
    }
    const tagIndex = this.getAllTags(apiBaseUrl, repository).then((tags) =>
      buildTagIndex(versioningApi, packageName, depName, tags),
    );
    // Share the promise so that concurrent changelogs of one repository build
    // the index once
    memCache.set(cacheKey, tagIndex);
    try {
      return await tagIndex;
    } catch (err) {
      memCache.set(cacheKey, undefined);
      throw err;
    }
  }

  private findTagOfRelease(
    versioningApi: allVersioning.VersioningApi,
    depNewVersion: string,
    tagIndex: TagIndex,
  ): string | undefined {
    const { releaseRegexPrefix } = tagIndex;
    const exactReleaseRegex = regEx(`${releaseRegexPrefix}${depNewVersion}`);
    // Only tags with a release prefix can match it
    const exactTagsList = tagIndex.prefixedTags.filter((tag) =>
      exactReleaseRegex.test(tag),
    );
    if (exactTagsList.length) {
      const regex = regEx(releaseRegexPrefix);
      return mostPreciseTag(
        exactTagsList
          .filter((tag) => versioningApi.isVersion(tag.replace(regex, '')))
          .filter((tag) =>
            versioningApi.equals(tag.replace(regex, ''), depNewVersion),
          ),
      );
    }

    function isRelease(entry: TagIndexEntry): boolean {
      return versioningApi.equals(entry.stripped, depNewVersion);
    }
    const hits = [depNewVersion, `v${depNewVersion}`]
      .flatMap((name) => coerceArray(tagIndex.byName.get(name)))
      .filter(isRelease);
    if (!hits.length) {
      return mostPreciseTag(
        tagIndex.entries.filter(isRelease).map(({ tag }) => tag),
      );
    }
    // A coerced match can only win over a tag named after the version when it
    // is more precise, so only those tags need the versioning comparison
    const minPrecision = Math.min(...hits.map(({ precision }) => precision));
    const morePrecise = tagIndex.entries.filter(
      (entry) => entry.precision > minPrecision && isRelease(entry),
    );
    return mostPreciseTag(
      [...hits, ...morePrecise]
        .sort((a, b) => a.position - b.position)
        .map(({ tag }) => tag),
    );
  }

  private getRef(
    versioningApi: allVersioning.VersioningApi,
    release: Release,
    tagIndex: TagIndex,
  ): string | null {
    const tagName = this.findTagOfRelease(
      versioningApi,
      release.version,
      tagIndex,
    );
    if (isNonEmptyString(tagName)) {
      return tagName;
    }
    if (isNonEmptyString(release.gitRef)) {
      return release.gitRef;
    }
    return null;
  }

  private getCacheKey(
    sourceUrl: string,
    packageName: string,
    prev: string,
    next: string,
  ): string {
    return buildCacheKey(slugifyUrl(sourceUrl), packageName, prev, next);
  }

  getBaseUrl(config: BranchUpgradeConfig): string {
    const parsedUrl = parseUrl(config.sourceUrl);
    if (isNullOrUndefined(parsedUrl)) {
      return '';
    }
    const protocol = parsedUrl.protocol.replace(regEx(/^git\+/), '');
    const host = parsedUrl.host;
    return `${protocol}//${host}/`;
  }

  getNotesCacheKey(project: ChangeLogProject): string {
    const { repository, sourceDirectory } = project;
    return buildCacheKey(repository, sourceDirectory);
  }

  getRepositoryFromUrl(config: BranchUpgradeConfig): string {
    const parsedUrl = parseUrl(config.sourceUrl);
    if (isNullOrUndefined(parsedUrl)) {
      return '';
    }
    const pathname = parsedUrl.pathname;
    return trimSlashes(pathname).replace(regEx(/\.git$/), '');
  }

  protected hasValidToken(_config: BranchUpgradeConfig): {
    isValid: boolean;
    error?: ChangeLogError;
  } {
    return { isValid: true };
  }

  protected shouldSkipPackage(_config: BranchUpgradeConfig): boolean {
    return false;
  }

  hasValidRepository(repository: string): boolean {
    return repository.split('/').length === 2;
  }

  /**
   * Build the URL to the changelog markdown file for the release notes.
   * Platform sources can override this to match their web UI conventions.
   */
  getNotesSourceUrl(
    baseUrl: string,
    repository: string,
    changelogFile: string,
  ): string {
    return joinUrlParts(baseUrl, repository, 'blob', 'HEAD', changelogFile);
  }

  /**
   * Build the URL pointing to a specific heading within the changelog markdown
   * file. Platform sources can override this to match their anchor conventions.
   */
  getReleaseNotesMdAnchorUrl(notesSourceUrl: string, heading: string): string {
    const mdHeadingLink = heading
      .replace(regEx(/[[\]()]/g), ' ')
      .replace(regEx(/^\s*#*\s*/), '')
      .split(' ')
      .filter(isTruthy)
      .filter((word) => !isHttpUrl(word))
      .join('-')
      .replace(regEx(/[^A-Za-z0-9-]/g), '');
    return `${notesSourceUrl}#${mdHeadingLink}`;
  }
}
