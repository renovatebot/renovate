import type { GithubGraphqlResponse, GithubHttp } from '../../http/github.ts';
import { regEx } from '../../regex.ts';
import { getApiBaseUrl } from '../url.ts';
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
}

type RepositoryFields = Record<string, unknown>;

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

async function queryBatch(
  config: GithubPackageConfig,
  http: GithubHttp,
  names: string[],
  result: GithubTagsAndReleases,
): Promise<void> {
  const [owner, name] = config.packageName.split('/');
  const variables: Record<string, string> = { owner, name };
  for (const [i, tagName] of names.entries()) {
    variables[`ref${i}`] = `refs/tags/${tagName}`;
    variables[`tag${i}`] = tagName;
  }

  const { body } = await http.postJson<
    GithubGraphqlResponse<{ repository: RepositoryFields | null }>
  >('/graphql', {
    baseUrl: getApiBaseUrl(config.registryUrl).replace(regEx(/\/v3\/$/), '/'),
    repository: config.packageName,
    readOnly: true,
    body: { query: buildQuery(names.length), variables },
  });

  if (body.errors?.length) {
    throw new AggregateError(
      body.errors.map(({ message }) => new Error(message)),
      'GitHub GraphQL: failed to look up tags and releases by name',
    );
  }

  const repository = body.data?.repository;
  if (!repository) {
    throw new Error('GitHub GraphQL: failed to obtain repository data');
  }

  for (const [i, tagName] of names.entries()) {
    const tag = repository[`tag${i}`] as GithubGraphqlTag | null;
    const tagItem = tag && tagsAdapter.transform({ ...tag, version: tagName });
    if (tagItem) {
      result.tags.push(tagItem);
    }

    const release = repository[`release${i}`] as GithubGraphqlRelease | null;
    const releaseItem = release && releasesAdapter.transform(release);
    if (releaseItem) {
      result.releases.push(releaseItem);
    }
  }
}

/**
 * Looks up the tags and the GitHub Releases with the given names, without listing all tags and releases of the repository.
 *
 * Names which have no tag or no published release are left out of the result.
 */
export async function fetchTagsAndReleasesByName(
  config: GithubPackageConfig,
  http: GithubHttp,
  names: string[],
): Promise<GithubTagsAndReleases> {
  const result: GithubTagsAndReleases = { tags: [], releases: [] };
  for (let i = 0; i < names.length; i += namesPerQuery) {
    await queryBatch(config, http, names.slice(i, i + namesPerQuery), result);
  }
  return result;
}
