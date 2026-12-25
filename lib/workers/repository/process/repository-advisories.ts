import type { Ecosystem, Osv } from '@renovatebot/osv-offline';
import { isNonEmptyString, isTruthy } from '@sindresorhus/is';
import { z } from 'zod/v4';
import {
  applyDatasourceDefaultConfig,
  mergeChildConfig,
} from '../../../config/index.ts';
import type { RenovateConfig } from '../../../config/types.ts';
import { PLATFORM_RATE_LIMIT_EXCEEDED } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import type { GetPkgReleasesConfig } from '../../../modules/datasource/index.ts';
import { getRawPkgReleases } from '../../../modules/datasource/index.ts';
import type {
  PackageDependency,
  PackageFile,
} from '../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../modules/versioning/index.ts';
import { coerceArray } from '../../../util/array.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import { withCache } from '../../../util/cache/package/with-cache.ts';
import { GithubHttp } from '../../../util/http/github.ts';
import { isNotFound } from '../../../util/http/status.ts';
import { coerceObject } from '../../../util/object.ts';
import { applyPackageRules } from '../../../util/package-rules/index.ts';
import { regEx } from '../../../util/regex.ts';
import { LooseArray, Nullish } from '../../../util/schema-utils/index.ts';

const http = new GithubHttp();

const rateLimitedCacheKey = 'github-repository-advisories-rate-limited';

const githubRepositoryRegex = regEx(
  /^https:\/\/github\.com\/(?<repository>[^/]+\/[^/]+?)(?:\.git)?$/i,
);
const operatorSpacingRegex = regEx(/(?<operator>>=|<=|>|<|=)\s+/g);
const comparatorRegex = regEx(
  /^(?<operator>>=|<=|>|<|=)?v?(?<version>\d[^\s,]*?)(?<orLater>\+)?$/,
);

/**
 * Maps the ecosystem names of GitHub repository advisories to OSV ecosystem names.
 *
 * @see https://docs.github.com/en/rest/security-advisories/repository-advisories
 */
const githubToOsvEcosystem: Record<string, Ecosystem | undefined> = {
  composer: 'Packagist',
  erlang: 'Hex',
  go: 'Go',
  maven: 'Maven',
  npm: 'npm',
  nuget: 'NuGet',
  pip: 'PyPI',
  rubygems: 'RubyGems',
  rust: 'crates.io',
};

const CvssVector = Nullish(
  z.object({ vector_string: Nullish(z.string()) }),
).transform((cvss) => cvss?.vector_string);

const RepositoryAdvisory = z.object({
  ghsa_id: z.string(),
  cve_id: Nullish(z.string()),
  html_url: z.string(),
  summary: z.string(),
  description: Nullish(z.string()),
  severity: Nullish(z.string()),
  state: z.string(),
  published_at: Nullish(z.string()),
  updated_at: z.string(),
  withdrawn_at: Nullish(z.string()),
  cvss_severities: Nullish(
    z.object({ cvss_v3: CvssVector, cvss_v4: CvssVector }),
  ),
  vulnerabilities: LooseArray(
    z.object({
      package: z.object({ ecosystem: z.string(), name: z.string() }),
      vulnerable_version_range: Nullish(z.string()),
      patched_versions: Nullish(z.string()),
    }),
  ).catch([]),
});
type RepositoryAdvisory = z.infer<typeof RepositoryAdvisory>;
type AffectedPackage = RepositoryAdvisory['vulnerabilities'][number];

const RepositoryAdvisories = LooseArray(RepositoryAdvisory, {
  onError: ({ error }) => {
    logger.debug(
      { err: error },
      'Repository advisories: failed to parse some advisories',
    );
  },
}).transform((advisories) =>
  advisories.filter(
    ({ state, withdrawn_at }) => state === 'published' && !withdrawn_at,
  ),
);

interface Comparator {
  operator: string;
  version: string;
}

/**
 * Returns the URL of the repository advisory which `vulnerability` was created from, if any.
 */
export function getRepositoryAdvisoryUrl(
  vulnerability: Osv.Vulnerability,
): string | undefined {
  return vulnerability.database_specific?.repository_advisory_url as
    string | undefined;
}

/**
 * Completes a partial version such as `2` or `2.1` when the versioning needs all of its parts.
 */
function toVersion(
  value: string,
  versioningApi: VersioningApi,
): string | undefined {
  return [value, `${value}.0`, `${value}.0.0`].find((version) =>
    versioningApi.isVersion(version),
  );
}

/**
 * Parses a list of comparators, or returns `null` if any part of it is not a comparator.
 */
function parseComparators(
  input: string,
  versioningApi: VersioningApi,
): Comparator[] | null {
  const comparators: Comparator[] = [];
  const parts = input
    .replace(operatorSpacingRegex, '$<operator>')
    .split(regEx(/[\s,]+/))
    .filter(isTruthy);
  for (const part of parts) {
    const groups = comparatorRegex.exec(part)?.groups;
    const version = groups && toVersion(groups.version, versioningApi);
    if (!version) {
      return null;
    }
    const defaultOperator = groups.orLater ? '>=' : '=';
    comparators.push({ operator: groups.operator ?? defaultOperator, version });
  }
  return comparators;
}

function getPatchedVersions(
  input: string,
  versioningApi: VersioningApi,
): string[] {
  return coerceArray(parseComparators(input, versioningApi))
    .filter(({ operator }) => operator === '=' || operator === '>=')
    .map(({ version }) => version)
    .sort((a, b) => versioningApi.sortVersions(a, b));
}

/**
 * Returns the first version of the release line after the one of `version`, or `null` if `nextVersion` is in the same release line.
 */
function getNextReleaseLine(
  version: string,
  nextVersion: string,
  versioningApi: VersioningApi,
): string | null {
  const major = versioningApi.getMajor(version)!;
  const minor = versioningApi.getMinor(version)!;
  if (major !== versioningApi.getMajor(nextVersion)) {
    return `${major + 1}.0.0`;
  }
  if (minor !== versioningApi.getMinor(nextVersion)) {
    return `${major}.${minor + 1}.0`;
  }
  return null;
}

/**
 * Returns the events for a range without upper bound, which ends at the patched version of each release line.
 */
function getReleaseLineEvents(
  patchedVersions: string[],
  versioningApi: VersioningApi,
): Osv.Event[] {
  const events: Osv.Event[] = [];
  for (const [index, fixed] of patchedVersions.entries()) {
    const nextVersion = patchedVersions[index + 1];
    if (!nextVersion) {
      events.push({ fixed });
      continue;
    }
    const introduced = getNextReleaseLine(fixed, nextVersion, versioningApi);
    if (introduced) {
      events.push({ fixed }, { introduced });
    }
  }
  return events;
}

function toOsvEvents(
  comparators: Comparator[],
  patchedVersions: string[],
  versioningApi: VersioningApi,
): Osv.Event[] | null {
  const lower = comparators.filter(({ operator }) => operator.startsWith('>'));
  const upper = comparators.filter(({ operator }) => operator.startsWith('<'));
  if (
    lower.length > 1 ||
    upper.length > 1 ||
    lower.length + upper.length !== comparators.length
  ) {
    return null;
  }

  const introduced = lower[0]?.version ?? '0';
  const events: Osv.Event[] = [{ introduced }];

  if (upper.length === 0) {
    return [...events, ...getReleaseLineEvents(patchedVersions, versioningApi)];
  }

  const [{ operator, version }] = upper;
  if (operator === '<') {
    return [...events, { fixed: version }];
  }

  events.push({ last_affected: version });
  const fixed = patchedVersions.find((patched) =>
    versioningApi.isGreaterThan(patched, version),
  );
  if (fixed) {
    events.push({ fixed });
  }
  return events;
}

function toOsvAffected(
  affectedPackage: AffectedPackage,
  osvPackage: Osv.Package,
  versioningApi: VersioningApi,
): Osv.Affected | null {
  const range = affectedPackage.vulnerable_version_range?.trim() ?? '';
  const patched = affectedPackage.patched_versions?.trim() ?? '';
  if (!range && !patched) {
    return null;
  }

  const comparators = parseComparators(range, versioningApi);
  if (!comparators) {
    return null;
  }
  const patchedVersions = getPatchedVersions(patched, versioningApi);

  if (
    comparators.length > 0 &&
    comparators.every(({ operator }) => operator === '=')
  ) {
    return {
      package: osvPackage,
      versions: comparators.map(({ version }) => version),
      ranges: [
        {
          type: 'ECOSYSTEM',
          events: patchedVersions.map((fixed) => ({ fixed })),
        },
      ],
    };
  }

  const events = toOsvEvents(comparators, patchedVersions, versioningApi);
  if (!events) {
    return null;
  }
  return { package: osvPackage, ranges: [{ type: 'ECOSYSTEM', events }] };
}

function isSamePackage(
  { ecosystem, name }: AffectedPackage['package'],
  osvPackage: Osv.Package,
): boolean {
  if (githubToOsvEcosystem[ecosystem] !== osvPackage.ecosystem) {
    return false;
  }
  if (ecosystem === 'pip') {
    // https://peps.python.org/pep-0503/#normalized-names
    return (
      name.toLowerCase().replace(regEx(/[_.-]+/g), '-') === osvPackage.name
    );
  }
  return name === osvPackage.name;
}

function toOsvVulnerability(
  advisory: RepositoryAdvisory,
  osvPackage: Osv.Package,
  versioningApi: VersioningApi,
): Osv.Vulnerability {
  const affected: Osv.Affected[] = [];
  for (const vulnerability of advisory.vulnerabilities) {
    if (!isSamePackage(vulnerability.package, osvPackage)) {
      continue;
    }
    const osvAffected = toOsvAffected(vulnerability, osvPackage, versioningApi);
    if (osvAffected) {
      affected.push(osvAffected);
    } else {
      logger.debug(
        {
          packageName: osvPackage.name,
          range: vulnerability.vulnerable_version_range,
          patchedVersions: vulnerability.patched_versions,
        },
        `Skipping unsupported version range of repository advisory ${advisory.ghsa_id}`,
      );
    }
  }

  const severity: Osv.Severity[] = [];
  const { cvss_v3, cvss_v4 } = coerceObject(advisory.cvss_severities);
  if (cvss_v4) {
    severity.push({ type: 'CVSS_V4', score: cvss_v4 });
  }
  if (cvss_v3) {
    severity.push({ type: 'CVSS_V3', score: cvss_v3 });
  }

  return {
    id: advisory.ghsa_id,
    modified: advisory.updated_at,
    aliases: [advisory.cve_id].filter(isNonEmptyString),
    summary: advisory.summary,
    ...(advisory.description && { details: advisory.description }),
    severity,
    affected,
    references: [{ type: 'ADVISORY', url: advisory.html_url }],
    database_specific: {
      ...(advisory.severity && { severity: advisory.severity }),
      repository_advisory_url: advisory.html_url,
    },
  };
}

async function fetchRepositoryAdvisories(
  repository: string,
): Promise<RepositoryAdvisory[]> {
  if (memCache.get<boolean>(rateLimitedCacheKey)) {
    throw new Error(PLATFORM_RATE_LIMIT_EXCEEDED);
  }

  try {
    const { body } = await http.getJson(
      `https://api.github.com/repos/${repository}/security-advisories?state=published&per_page=100`,
      { paginate: true },
      RepositoryAdvisories,
    );
    return body;
  } catch (err) {
    if (isNotFound(err)) {
      logger.debug(`Repository advisories: ${repository} not found`);
      return [];
    }
    if (err.message === PLATFORM_RATE_LIMIT_EXCEEDED) {
      memCache.set(rateLimitedCacheKey, true);
    }
    throw err;
  }
}

async function getSourceUrl(
  packageFileConfig: RenovateConfig & PackageFile,
  dep: PackageDependency,
): Promise<string | null | undefined> {
  if (dep.sourceUrl) {
    return dep.sourceUrl;
  }
  const depConfig = await applyPackageRules(
    applyDatasourceDefaultConfig(mergeChildConfig(packageFileConfig, dep)),
    'pre-lookup',
  );
  const releases = await getRawPkgReleases(
    depConfig as GetPkgReleasesConfig,
  ).unwrapOrNull();
  return releases?.sourceUrl;
}

/**
 * Returns the advisories which the GitHub repository of `dep` has published for it, except for those in `knownVulnerabilities`.
 */
export async function getRepositoryVulnerabilities(
  packageFileConfig: RenovateConfig & PackageFile,
  dep: PackageDependency,
  osvPackage: Osv.Package,
  versioningApi: VersioningApi,
  knownVulnerabilities: Osv.Vulnerability[],
): Promise<Osv.Vulnerability[]> {
  try {
    const sourceUrl = await getSourceUrl(packageFileConfig, dep);
    const repository = githubRepositoryRegex.exec(sourceUrl ?? '')?.groups
      ?.repository;
    if (!repository) {
      logger.trace(`No GitHub repository found for ${osvPackage.name}`);
      return [];
    }

    const advisories = await withCache(
      {
        namespace: 'github-repository-advisories',
        key: repository.toLowerCase(),
        ttlMinutes: 60,
        public: true,
        fallback: true,
      },
      () => fetchRepositoryAdvisories(repository),
    );

    const knownIds = new Set(
      knownVulnerabilities.flatMap(({ id, aliases }) => [
        id,
        ...coerceArray(aliases),
      ]),
    );
    return advisories
      .filter(({ ghsa_id, cve_id }) =>
        [ghsa_id, cve_id].every((id) => !id || !knownIds.has(id)),
      )
      .map((advisory) =>
        toOsvVulnerability(advisory, osvPackage, versioningApi),
      );
  } catch (err) {
    if (err.message === PLATFORM_RATE_LIMIT_EXCEEDED) {
      logger.once.warn(
        'GitHub rate limit exceeded, skipping the remaining repository advisories',
      );
      return [];
    }
    logger.warn(
      { err, packageName: osvPackage.name },
      'Error fetching repository advisories for package',
    );
    return [];
  }
}
