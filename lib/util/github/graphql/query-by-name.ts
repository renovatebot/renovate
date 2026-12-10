import { isString } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../array.ts';
import type { GithubHttp } from '../../http/github.ts';
import { regEx } from '../../regex.ts';
import { getApiBaseUrl } from '../url.ts';
import { canBeSolvedByShrinking } from './datasource-fetcher.ts';
import type { GithubGraphqlRelease } from './query-adapters/releases-query-adapter.ts';
import {
  releaseFields,
  adapter as releasesAdapter,
} from './query-adapters/releases-query-adapter.ts';
import type { GithubGraphqlTag } from './query-adapters/tags-query-adapter.ts';
import {
  tagFields,
  adapter as tagsAdapter,
} from './query-adapters/tags-query-adapter.ts';
import type {
  GithubPackageConfig,
  GithubReleaseItem,
  GithubTagItem,
} from './types.ts';

/**
 * Each name is looked up as a tag and as a release, so a query has twice as many fields.
 */
const namesPerQuery = 50;

export interface GithubTagsAndReleases {
  tags: GithubTagItem[];
  releases: GithubReleaseItem[];
  /**
   * The names whose lookup failed, so it is unknown whether they have a tag or a release.
   */
  failedNames: string[];
}

type RepositoryFields = Record<string, unknown>;

interface GraphqlError {
  message: string;
  path?: (string | number)[];
}

/**
 * A GraphQL response can carry `errors` next to the `data` of the fields which did resolve.
 */
interface ByNameResponse {
  data?: { repository?: RepositoryFields | null } | null;
  errors?: GraphqlError[];
}

interface BatchFailure {
  names: string[];
  err: Error;
  /**
   * Whether the request failed as a whole, rather than single fields of it.
   */
  isRequestFailure: boolean;
}

function buildQuery(count: number): string {
  const variables: string[] = [];
  const fields: string[] = [];
  for (let i = 0; i < count; i += 1) {
    variables.push(`$ref${i}: String!`, `$tag${i}: String!`);
    fields.push(
      `tag${i}: ref(qualifiedName: $ref${i}) { ${tagFields} }`,
      `release${i}: release(tagName: $tag${i}) { ${releaseFields} }`,
    );
  }

  return `
    query($owner: String!, $name: String!, ${variables.join(', ')}) {
      repository(owner: $owner, name: $name) {
        ${fields.join('\n')}
      }
    }
  `;
}

/**
 * Builds the error in the same way as `GithubGraphqlDatasourceFetcher` does, so that `canBeSolvedByShrinking` classifies it in the same way.
 */
function toError(errors: GraphqlError[]): Error {
  if (errors.length === 1) {
    return new Error(errors[0].message);
  }

  return new AggregateError(
    errors.map(({ message }) => new Error(message)),
    'GitHub GraphQL: failed to look up tags and releases by name',
  );
}

/**
 * The aliases of the repository fields which the errors name, or `null` if an error names no repository field.
 */
function getFailedAliases(errors: GraphqlError[]): Set<string> | null {
  const aliases = new Set<string>();
  for (const { path } of errors) {
    const alias = path?.[1];
    if (path?.[0] !== 'repository' || !isString(alias)) {
      return null;
    }
    aliases.add(alias);
  }
  return aliases;
}

function isFailedName(
  failedAliases: Set<string> | null,
  index: number,
  fields: unknown[],
): boolean {
  if (failedAliases) {
    return (
      failedAliases.has(`tag${index}`) || failedAliases.has(`release${index}`)
    );
  }

  // an error which names no field can belong to any field without a value
  return fields.some((field) => !field);
}

async function queryBatch(
  config: GithubPackageConfig,
  http: GithubHttp,
  names: string[],
  result: GithubTagsAndReleases,
): Promise<BatchFailure | null> {
  const [owner, name] = config.packageName.split('/');
  const variables: Record<string, string> = { owner, name };
  for (const [i, tagName] of names.entries()) {
    variables[`ref${i}`] = `refs/tags/${tagName}`;
    variables[`tag${i}`] = tagName;
  }

  let body: ByNameResponse;
  try {
    const res = await http.postJson<ByNameResponse>('/graphql', {
      baseUrl: getApiBaseUrl(config.registryUrl).replace(regEx(/\/v3\/$/), '/'),
      repository: config.packageName,
      readOnly: true,
      body: { query: buildQuery(names.length), variables },
    });
    body = res.body;
  } catch (err) {
    return { names, err, isRequestFailure: true };
  }

  const errors = coerceArray(body.errors);
  const repository = body.data?.repository;
  if (!repository) {
    const err = errors.length
      ? toError(errors)
      : new Error('GitHub GraphQL: failed to obtain repository data');
    return { names, err, isRequestFailure: true };
  }

  const failedAliases = getFailedAliases(errors);
  const failedNames: string[] = [];
  for (const [i, tagName] of names.entries()) {
    const tag = repository[`tag${i}`] as GithubGraphqlTag | null | undefined;
    const release = repository[`release${i}`] as
      GithubGraphqlRelease | null | undefined;
    if (isFailedName(failedAliases, i, [tag, release])) {
      failedNames.push(tagName);
      continue;
    }

    const tagItem = tag && tagsAdapter.transform({ ...tag, version: tagName });
    if (tagItem) {
      result.tags.push(tagItem);
    }

    const releaseItem = release && releasesAdapter.transform(release);
    if (releaseItem) {
      result.releases.push(releaseItem);
    }
  }

  if (!failedNames.length) {
    return null;
  }

  return { names: failedNames, err: toError(errors), isRequestFailure: false };
}

/**
 * Looks up the tags and the GitHub Releases with the given names, without listing all tags and releases of the repository.
 *
 * Names which have no tag or no published release are left out of the result. A failed query is repeated as two queries with half of its names each, down to single names, when a smaller query can avoid the error. The names whose lookup failed are listed in `failedNames`.
 */
export async function fetchTagsAndReleasesByName(
  config: GithubPackageConfig,
  http: GithubHttp,
  names: string[],
): Promise<GithubTagsAndReleases> {
  const result: GithubTagsAndReleases = {
    tags: [],
    releases: [],
    failedNames: [],
  };

  const queue: string[][] = [];
  for (let i = 0; i < names.length; i += namesPerQuery) {
    queue.push(names.slice(i, i + namesPerQuery));
  }

  for (let batch = queue.shift(); batch; batch = queue.shift()) {
    const failure = await queryBatch(config, http, batch, result);
    if (!failure) {
      continue;
    }

    const { names: failedNames, err, isRequestFailure } = failure;
    if (failedNames.length > 1 && canBeSolvedByShrinking(err)) {
      const half = Math.ceil(failedNames.length / 2);
      queue.unshift(failedNames.slice(0, half), failedNames.slice(half));
      continue;
    }

    logger.debug(
      { err },
      `GitHub GraphQL: failed to look up ${failedNames.length} tags and releases of ${config.packageName} by name`,
    );
    result.failedNames.push(...failedNames);

    if (isRequestFailure) {
      // a smaller query cannot avoid this error, so the remaining queries would fail in the same way
      result.failedNames.push(...queue.flat());
      break;
    }
  }

  return result;
}
