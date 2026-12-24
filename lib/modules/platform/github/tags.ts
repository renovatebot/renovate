import type {
  GithubHttp,
  GithubHttpOptions,
} from '../../../util/http/github.ts';

/**
 * Read the tag names on the first page of a repository's tags.
 *
 * The URL is relative to the API root, which comes from `options.baseUrl`, or
 * from the `Http` instance's own base URL when the caller reads the host it is
 * configured for.
 *
 * https://docs.github.com/en/rest/repos/repos#list-repository-tags
 */
export async function getTags(
  http: GithubHttp,
  repo: string,
  options: GithubHttpOptions = {},
): Promise<string[]> {
  const res = await http.getJsonUnchecked<{ name: string }[]>(
    `repos/${repo}/tags?per_page=100`,
    options,
  );
  return res.body.map(({ name }) => name);
}
