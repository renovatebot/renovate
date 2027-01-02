import type { GithubRestRelease } from '../../../util/github/types.ts';
import type {
  GithubHttp,
  GithubHttpOptions,
} from '../../../util/http/github.ts';

/**
 * Read the first page of a repository's releases, newest first.
 *
 * The URL is relative to the API root, which comes from `options.baseUrl`, or
 * from the `Http` instance's own base URL when the caller reads the host it is
 * configured for.
 *
 * https://docs.github.com/en/rest/releases/releases#list-releases
 */
export async function getReleases(
  http: GithubHttp,
  repo: string,
  options: GithubHttpOptions = {},
): Promise<GithubRestRelease[]> {
  const res = await http.getJsonUnchecked<GithubRestRelease[]>(
    `repos/${repo}/releases?per_page=100`,
    options,
  );
  return res.body;
}
