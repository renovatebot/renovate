import {
  isDate,
  isNonEmptyString,
  isNullOrUndefined,
  isTruthy,
  isUndefined,
} from '@sindresorhus/is';
import { DateTime } from 'luxon';
import MarkdownIt from 'markdown-it';
import { instrument } from '../../../../../instrumentation/index.ts';
import {
  ATTR_RENOVATE_CHANGELOG_PLATFORM,
  ATTR_RENOVATE_DEP_NAME,
  ATTR_RENOVATE_PACKAGE_NAME,
  type RenovateSpanOptions,
} from '../../../../../instrumentation/types.ts';
import { logger } from '../../../../../logger/index.ts';
import { extractVersionFromGroups } from '../../../../../modules/datasource/common.ts';
import { platform } from '../../../../../modules/platform/index.ts';
import { coerceArray } from '../../../../../util/array.ts';
import * as memCache from '../../../../../util/cache/memory/index.ts';
import * as packageCache from '../../../../../util/cache/package/index.ts';
import { buildCacheKey } from '../../../../../util/cache/package/key.ts';
import type { PackageCacheNamespace } from '../../../../../util/cache/package/types.ts';
import { detectPlatform } from '../../../../../util/common.ts';
import { isNotFound } from '../../../../../util/http/status.ts';
import { linkify } from '../../../../../util/markdown.ts';
import { newlineRegex, regEx } from '../../../../../util/regex.ts';
import { coerceString } from '../../../../../util/string.ts';
import { isHttpUrl } from '../../../../../util/url.ts';
import type { BranchUpgradeConfig } from '../../../../types.ts';
import type { ChangeLogSource } from './source.ts';
import type {
  ChangeLogFile,
  ChangeLogNotes,
  ChangeLogProject,
  ChangeLogRelease,
  ChangeLogResult,
} from './types.ts';

const markdown = new MarkdownIt('zero');
markdown.enable(['heading', 'lheading', 'fence']);

const repositoriesToSkipMdFetching = [
  'facebook/react-native',
  'react/react-native',
];

// Per the OCI distribution reference grammar a leading path segment is a host
// when it contains a `.` or a `:`. Go module paths are qualified the same way.
const hostQualifiedNameRegex = regEx(
  /^(?:localhost(?::\d+)?|[^/]+[.:][^/]*)\/(?<unqualifiedName>.+)$/,
);

function spanOptions(
  project: ChangeLogProject | undefined,
): RenovateSpanOptions {
  return {
    attributes: {
      [ATTR_RENOVATE_DEP_NAME]: project?.depName,
      [ATTR_RENOVATE_PACKAGE_NAME]: project?.packageName,
      [ATTR_RENOVATE_CHANGELOG_PLATFORM]: project?.type,
    },
  };
}

export async function getReleaseList(
  project: ChangeLogProject,
  release: ChangeLogRelease,
  source: ChangeLogSource,
): Promise<ChangeLogNotes[]> {
  return instrument(
    'getReleaseList',
    async () => {
      logger.trace('getReleaseList()');
      const { apiBaseUrl, repository, type } = project;
      try {
        return await source.getReleaseList(project, release);
      } catch (err) {
        if (isNotFound(err)) {
          logger.debug({ repository, type, apiBaseUrl }, 'getReleaseList 404');
        } else {
          logger.debug(
            { repository, type, apiBaseUrl, err },
            'getReleaseList error',
          );
        }
      }
      return [];
    },
    spanOptions(project),
  );
}

export function getCachedReleaseList(
  project: ChangeLogProject,
  release: ChangeLogRelease,
  source: ChangeLogSource,
): Promise<ChangeLogNotes[]> {
  return instrument(
    'getCachedReleaseList',
    async () => {
      const { repository, apiBaseUrl } = project;
      const cacheKey = buildCacheKey('getReleaseList', apiBaseUrl, repository);
      const cachedResult = memCache.get<Promise<ChangeLogNotes[]>>(cacheKey);
      // istanbul ignore if
      if (cachedResult !== undefined) {
        return cachedResult;
      }
      const promisedRes = getReleaseList(project, release, source);
      memCache.set(cacheKey, promisedRes);
      return promisedRes;
    },
    spanOptions(project),
  );
}

export function massageBody(
  input: string | undefined | null,
  baseUrl: string,
): string {
  const baseUrlForRegex = RegExp.escape(baseUrl);
  let body = coerceString(input);
  // Convert line returns
  body = body.replace(regEx(/\r\n/g), '\n');
  // semantic-release cleanup
  body = body.replace(regEx(/^<a name="[^"]*"><\/a>\n/), '');
  body = body.replace(
    regEx(
      `^##? \\[[^\\]]*\\]\\(${baseUrlForRegex}[^/]*/[^/]*/compare/.*?\\n`,
      undefined,
      false,
    ),
    '',
  );
  // Clean-up unnecessary commits link
  body = `\n${body}\n`.replace(
    regEx(`\\n${baseUrlForRegex}[^/]+/[^/]+/compare/[^\\n]+(\\n|$)`),
    '\n',
  );
  // Reduce headings size
  body = body
    .split(regEx(/(?<codeBlock>```[\s\S]*?```)/g))
    .map((part) =>
      part.startsWith('```') // do not modify # inside of codeblocks
        ? part
        : part
            .replace(regEx(/\n\s*####? /g), '\n##### ')
            .replace(regEx(/\n\s*## /g), '\n#### ')
            .replace(regEx(/\n\s*# /g), '\n### '),
    )
    .join('');
  // Trim whitespace
  return body.trim();
}

export function massageName(
  input: string | undefined | null,
  version: string | undefined,
): string | undefined {
  let name = input ?? '';

  if (version) {
    name = name.replace(regEx(`^(Release )?v?${version}`, 'i'), '').trim();
  }

  name = name.trim();
  if (!name.length) {
    return undefined;
  }

  return name;
}

export async function getReleaseNotes(
  project: ChangeLogProject,
  release: ChangeLogRelease,
  config: BranchUpgradeConfig,
  source: ChangeLogSource,
): Promise<ChangeLogNotes | null> {
  return await instrument(
    'getReleaseNotes',
    async () => {
      const { packageName, depName, repository } = project;
      const { version } = release;
      // TODO: types (#22198)
      logger.trace(
        `getReleaseNotes(${repository}, ${version}, ${packageName!}, ${depName!})`,
      );
      const releases = await getCachedReleaseList(project, release, source);
      logger.trace({ releases }, 'Release list from getReleaseList');
      let releaseNotes: ChangeLogNotes | null = null;

      let matchedRelease = findRelease(project, release, config, releases);
      if (isUndefined(matchedRelease) && isFreshRelease(release.date)) {
        const refreshedReleases = await getRefreshedReleaseList(
          project,
          source,
        );
        matchedRelease = findRelease(
          project,
          release,
          config,
          refreshedReleases,
        );
      }
      releaseNotes = await releaseNotesResult(matchedRelease, project);
      logger.trace({ releaseNotes });
      return releaseNotes;
    },
    spanOptions(project),
  );
}

async function getRefreshedReleaseList(
  project: ChangeLogProject,
  source: ChangeLogSource,
): Promise<ChangeLogNotes[]> {
  const { apiBaseUrl, repository, type } = project;
  try {
    const releases = await source.getRefreshedReleaseList(project);
    return coerceArray(releases);
  } catch (err) {
    logger.debug(
      { repository, type, apiBaseUrl, err },
      'getRefreshedReleaseList error',
    );
  }
  return [];
}

function findRelease(
  { packageName, depName }: ChangeLogProject,
  { version, gitRef }: ChangeLogRelease,
  config: BranchUpgradeConfig,
  releases: ChangeLogNotes[],
): ChangeLogNotes | undefined {
  let matchedRelease = getExactReleaseMatch(
    packageName,
    depName,
    version,
    releases,
  );
  if (isUndefined(matchedRelease)) {
    // no exact match of a release then check other cases
    matchedRelease = releases.find(
      (r) =>
        r.tag === version ||
        r.tag === `v${version}` ||
        r.tag === gitRef ||
        r.tag === `v${gitRef}`,
    );
  }
  if (isUndefined(matchedRelease) && config.extractVersion) {
    const extractVersionRegEx = regEx(config.extractVersion);
    matchedRelease = releases.find((r) => {
      const extractedVersionGroups = extractVersionRegEx.exec(r.tag!)?.groups;
      const extractedVersion = extractVersionFromGroups(extractedVersionGroups);
      return version === extractedVersion;
    });
  }
  return matchedRelease;
}

function getExactReleaseMatch(
  packageName: string | undefined,
  depName: string | undefined,
  version: string,
  releases: ChangeLogNotes[],
): ChangeLogNotes | undefined {
  const namePatterns = getNamePatterns(packageName, depName);
  if (!namePatterns.length) {
    return undefined;
  }

  const exactReleaseReg = regEx(
    `(?:^|/)(?:${namePatterns.join('|')})[@_/-]v?${RegExp.escape(version)}`,
  );
  const candidateReleases = releases.filter((r) => r.tag?.endsWith(version));
  const matchedRelease = candidateReleases.find((r) =>
    exactReleaseReg.test(r.tag!),
  );
  return matchedRelease;
}

/**
 * A registry host never appears in a Git tag, so a host-qualified name such as
 * an OCI chart `<registry>/<org>/<repo>/<chart>` can never match the tag that
 * publishes it, which is scoped by the chart name alone: `<chart>-<version>`.
 * For those names, also match against the name with its host stripped, and
 * against the trailing path segment alone. Names that are not host-qualified,
 * such as scoped npm packages, keep matching in full only, so their tag
 * prefixes stay as specific as they are today.
 */
function getNamePatterns(
  packageName: string | undefined,
  depName: string | undefined,
): string[] {
  const names = new Set<string>();
  for (const name of [packageName, depName]) {
    if (!isNonEmptyString(name)) {
      continue;
    }
    names.add(name);

    const unqualifiedName =
      hostQualifiedNameRegex.exec(name)?.groups?.unqualifiedName;
    if (isNonEmptyString(unqualifiedName)) {
      names.add(unqualifiedName);

      const trailingName = unqualifiedName.split('/').pop();
      if (isNonEmptyString(trailingName)) {
        names.add(trailingName);
      }
    }
  }
  return [...names].map((name) => RegExp.escape(name));
}

async function releaseNotesResult(
  releaseMatch: ChangeLogNotes | undefined,
  project: ChangeLogProject,
): Promise<ChangeLogNotes | null> {
  if (!releaseMatch) {
    return null;
  }
  const { baseUrl, repository } = project;
  const releaseNotes: ChangeLogNotes = { ...releaseMatch };
  if (detectPlatform(baseUrl) === 'gitlab') {
    releaseNotes.url = `${baseUrl}${repository}/tags/${releaseMatch.tag!}`;
  } else {
    // v8 ignore next -- a matched release always carries its own url
    releaseNotes.url = releaseMatch.url
      ? releaseMatch.url
      : /* istanbul ignore next */
        `${baseUrl}${repository}/releases/${releaseMatch.tag!}`;
  }
  // set body for release notes
  releaseNotes.body = massageBody(releaseNotes.body, baseUrl);
  releaseNotes.name = massageName(releaseNotes.name, releaseNotes.tag);
  if (releaseNotes.body.length || releaseNotes.name?.length) {
    try {
      if (baseUrl !== 'https://gitlab.com/') {
        releaseNotes.body = await linkify(releaseNotes.body, {
          repository: `${baseUrl}${repository}`,
        });
      }
    } catch (err) {
      logger.warn({ err, baseUrl, repository }, 'Error linkifying');
    }
  } else {
    return null;
  }

  return releaseNotes;
}

function sectionize(text: string, level: number): string[] {
  const sections: [number, number][] = [];
  const lines = text.split(newlineRegex);
  const tokens = markdown.parse(text, {});
  tokens.forEach((token) => {
    if (token.type === 'heading_open') {
      const lev = +token.tag.substring(1);
      if (lev <= level) {
        sections.push([lev, token.map![0]]);
      }
    }
  });
  sections.push([-1, lines.length]);
  const result: string[] = [];
  for (let i = 1; i < sections.length; i += 1) {
    const [lev, start] = sections[i - 1];
    const [, end] = sections[i];
    if (lev === level) {
      result.push(lines.slice(start, end).join('\n'));
    }
  }
  return result;
}

export async function getReleaseNotesMdFileInner(
  project: ChangeLogProject,
  source: ChangeLogSource,
): Promise<ChangeLogFile | null> {
  const { repository, type, apiBaseUrl, sourceDirectory } = project;
  try {
    return await source.getReleaseNotesMd(
      repository,
      apiBaseUrl,
      sourceDirectory,
    );
  } catch (err) {
    if (isNotFound(err)) {
      logger.debug(
        { repository, type, apiBaseUrl },
        'Error 404 getting changelog md',
      );
    } else {
      logger.debug(
        { err, repository, type, apiBaseUrl },
        'Error getting changelog md',
      );
    }
  }
  return null;
}

export function getReleaseNotesMdFile(
  project: ChangeLogProject,
  source: ChangeLogSource,
): Promise<ChangeLogFile | null> {
  return instrument(
    `getReleaseNotesMdFile`,
    () => {
      const { sourceDirectory, repository, apiBaseUrl } = project;
      const cacheKey = buildCacheKey(
        'getReleaseNotesMdFile@v2',
        repository,
        sourceDirectory,
        apiBaseUrl,
      );
      const cachedResult =
        memCache.get<Promise<ChangeLogFile | null>>(cacheKey);
      // istanbul ignore if
      if (cachedResult !== undefined) {
        return cachedResult;
      }
      const promisedRes = getReleaseNotesMdFileInner(project, source);
      memCache.set(cacheKey, promisedRes);
      return promisedRes;
    },
    spanOptions(project),
  );
}

export async function getReleaseNotesMd(
  project: ChangeLogProject,
  release: ChangeLogRelease,
  source: ChangeLogSource,
): Promise<ChangeLogNotes | null> {
  return await instrument(
    `getReleaseNotesMd`,
    async () => {
      const { baseUrl, repository, packageName } = project;
      const version = release.version;
      logger.trace(`getReleaseNotesMd(${repository}, ${version})`);

      if (shouldSkipChangelogMd(repository)) {
        return null;
      }

      const changelog = await getReleaseNotesMdFile(project, source);
      if (!changelog) {
        return null;
      }
      const { changelogFile } = changelog;
      const changelogMd = changelog.changelogMd.replace(
        regEx(/\n\s*<a name="[^"]*">.*?<\/a>\n/g),
        '\n',
      );
      for (const level of [1, 2, 3, 4, 5, 6, 7]) {
        const changelogParsed = sectionize(changelogMd, level);
        if (changelogParsed.length >= 2) {
          for (const section of changelogParsed) {
            try {
              // replace brackets and parenthesis with space
              const deParenthesizedSection = section.replace(
                regEx(/[[\]()]/g),
                ' ',
              );
              const [heading] = deParenthesizedSection.split(newlineRegex);
              const [parenthesizedHeading] = section.split(newlineRegex);
              const title = heading
                .replace(regEx(/^\s*#*\s*/), '')
                .split(' ')
                .filter(isTruthy);
              const body = section
                .replace(regEx(/.*?\n(?:-{3,}\n)?/), '')
                .trim();
              const notesSourceUrl = source.getNotesSourceUrl(
                baseUrl,
                repository,
                changelogFile,
              );
              const url = source.getReleaseNotesMdAnchorUrl(
                notesSourceUrl,
                parenthesizedHeading,
              );
              // Look for version in title
              for (const word of title) {
                if (word.includes(version) && !isHttpUrl(word)) {
                  logger.trace({ body }, `Found release notes for v${version}`);
                  return {
                    body: await linkifyBody(project, body),
                    url,
                    notesSourceUrl,
                  };
                }
              }
              // Look for version in body - useful for monorepos. First check for heading with "(yyyy-mm-dd)"
              const releasesRegex = regEx(/(?:[0-9]{4}-[0-9]{2}-[0-9]{2})/);
              if (packageName && heading.search(releasesRegex) !== -1) {
                // Now check if any line contains both the package name and the version
                // Skip Markdown link reference definitions (e.g. `[1.2.3]: https://…/compare/...`)
                // which Keep-a-Changelog files list at the bottom and would otherwise match every version.
                const linkRefDefRegex = regEx(/^\s*\[[^\]]+\]:\s*\S+/);
                const hasMatchingReleaseLine = body
                  .split('\n')
                  .filter(
                    (line) => !isHttpUrl(line) && !linkRefDefRegex.test(line),
                  )
                  .map((line) => line.replace(regEx(/https?:\/\/\S+/g), ''))
                  .some(
                    (line) =>
                      line.includes(packageName) && line.includes(version),
                  );
                if (hasMatchingReleaseLine) {
                  logger.trace({ body }, `Found release notes for v${version}`);
                  return {
                    body: await linkifyBody(project, body),
                    url,
                    notesSourceUrl,
                  };
                }
              }
            } catch (err) {
              logger.warn(
                { file: changelogFile, err },
                `Error parsing changelog file`,
              );
            }
          }
        }
        logger.trace(
          { repository },
          `No level ${level} changelogs headings found`,
        );
      }
      logger.trace(
        { repository, version },
        `No entry found in ${changelogFile}`,
      );
      return null;
    },
    spanOptions(project),
  );
}

function toDateTime(releaseDate?: string | Date | null): DateTime {
  return isDate(releaseDate)
    ? DateTime.fromJSDate(releaseDate)
    : DateTime.fromISO(releaseDate!);
}

/**
 * Whether the release was published less than an hour ago.
 */
export function isFreshRelease(releaseDate?: string | Date | null): boolean {
  const dt = toDateTime(releaseDate);
  return dt.isValid && DateTime.local().diff(dt, 'hours').hours < 1;
}

/**
 * Determine how long to cache release notes based on when the version was released.
 *
 * It's not uncommon for release notes to be updated shortly after the release itself,
 * so only cache for about an hour when the release is less than a week old. Otherwise,
 * cache for days. A compare-only fallback of a fresh release is cached for 5 minutes.
 */
export function releaseNotesCacheMinutes(
  releaseDate?: string | Date | null,
  compareOnly = false,
): number {
  if (compareOnly && isFreshRelease(releaseDate)) {
    return 5;
  }

  const dt = toDateTime(releaseDate);
  const now = DateTime.local();

  if (!dt.isValid || now.diff(dt, 'days').days < 7) {
    return 55;
  }

  if (now.diff(dt, 'months').months < 6) {
    return 1435; // 5 minutes shy of one day
  }

  return 14495; // 5 minutes shy of 10 days
}

export async function addReleaseNotes(
  input: ChangeLogResult | null | undefined,
  config: BranchUpgradeConfig,
  source: ChangeLogSource,
): Promise<ChangeLogResult | null> {
  return await instrument(
    `addReleaseNotes`,
    async () => {
      if (!input?.versions || !input.project?.type) {
        logger.debug('Missing project or versions');
        return input ?? null;
      }
      const output: ChangeLogResult = {
        ...input,
        versions: [],
        hasReleaseNotes: false,
      };

      const { repository, type: projectType } = input.project;
      const cacheNamespace: PackageCacheNamespace = `changelog-${projectType}-notes@v2`;
      const cacheKeyPrefix = source.getNotesCacheKey(input.project);

      const shouldTruncateToPlatformLimit = config.fetchChangeLogs === 'pr';
      const maxBodyLength = shouldTruncateToPlatformLimit
        ? platform.maxBodyLength()
        : 0;
      let fetchedNotesLength = 0;

      for (const v of input.versions) {
        let releaseNotes: ChangeLogNotes | null | undefined;

        if (
          !shouldTruncateToPlatformLimit ||
          fetchedNotesLength < maxBodyLength
        ) {
          const cacheKey = buildCacheKey(cacheKeyPrefix, v.version, v.gitRef);
          releaseNotes = await packageCache.get(cacheNamespace, cacheKey);
          if (!releaseNotes) {
            releaseNotes = await getReleaseNotesMd(input.project, v, source);
            if (isNullOrUndefined(releaseNotes)) {
              releaseNotes = await getReleaseNotes(
                input.project,
                v,
                config,
                source,
              );
            }

            let compareOnly = false;
            // If there is no release notes, at least try to show the compare URL
            if (!releaseNotes && v.compare.url) {
              releaseNotes = { url: v.compare.url, notesSourceUrl: '' };
              compareOnly = true;
            }

            // only write on a miss: writing a hit back would refresh its TTL, so a cached compare-only fallback would never be retried
            const cacheMinutes = releaseNotesCacheMinutes(v.date, compareOnly);
            await packageCache.set(
              cacheNamespace,
              cacheKey,
              releaseNotes,
              cacheMinutes,
            );
          }

          // when we have received enough changelog content to exceed the platform's limit, we should stop trying to look up more changelog entries, as we fetch newest releases first, so the most recent changelog entries will be visible in the PR
          if (shouldTruncateToPlatformLimit) {
            fetchedNotesLength += releaseNotes?.body?.length ?? 0;
            if (fetchedNotesLength >= maxBodyLength) {
              logger.debug(
                {
                  repository,
                  project: input.project,
                  skippingVersionFrom: v.version,
                  maxBodyLength,
                },
                `Already fetched enough changelogs to hit the platform PR body limit, skipping version ${v.version} and below`,
              );
            }
          }
        } else if (v.compare.url) {
          releaseNotes = { url: v.compare.url, notesSourceUrl: '' };
        }

        output.versions!.push({
          ...v,
          releaseNotes: releaseNotes!,
        });

        if (releaseNotes) {
          output.hasReleaseNotes = true;
        }
      }
      return output;
    },
    spanOptions(input?.project),
  );
}

/**
 * Skip fetching changelog/release-notes markdown files.
 * Will force a fallback to using GitHub release notes
 */
export function shouldSkipChangelogMd(repository: string): boolean {
  return repositoriesToSkipMdFetching.includes(repository);
}

async function linkifyBody(
  { baseUrl, repository }: ChangeLogProject,
  bodyStr: string,
): Promise<string> {
  const body = massageBody(bodyStr, baseUrl);
  if (body?.length) {
    try {
      return await linkify(body, {
        repository: `${baseUrl}${repository}`,
      });
    } catch (err) {
      logger.warn({ body, err }, 'linkify error');
    }
  }
  return body;
}
