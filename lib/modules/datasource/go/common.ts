import { isNonEmptyString } from '@sindresorhus/is';
import type { HostRule } from '../../../types/index.ts';
import { getSourceUrl as githubSourceUrl } from '../../../util/github/url.ts';
import { getSourceUrl as gitlabSourceUrl } from '../../../util/gitlab/url.ts';
import * as hostRules from '../../../util/host-rules.ts';
import { regEx } from '../../../util/regex.ts';
import { trimTrailingSlash } from '../../../util/url.ts';
import { BitbucketTagsDatasource } from '../bitbucket-tags/index.ts';
import { ForgejoTagsDatasource } from '../forgejo-tags/index.ts';
import { GiteaTagsDatasource } from '../gitea-tags/index.ts';
import { GithubTagsDatasource } from '../github-tags/index.ts';
import { GitlabTagsDatasource } from '../gitlab-tags/index.ts';

import { publicGoproxyUrl } from './env.ts';
import { parseGoproxy, parseNoproxy } from './goproxy-parser.ts';
import type { DataSource, GoproxyItem } from './types.ts';

/**
 * Whether a module's data may be written to a package cache which is shared with others.
 *
 * `GOPRIVATE`/`GONOPROXY` is how the user declares which modules are private, and `GOPROXY` decides who serves the rest: whatever the public proxy serves is public by definition, whereas a self-hosted proxy may serve modules which are not.
 *
 * `direct` only counts as public alongside the public proxy, which is how Go's own default `GOPROXY` is written: there, it is the fallback for what the public proxy doesn't have. On its own it means every module comes from its source, which tells us nothing about who may read it.
 *
 * An unset `GOPROXY` is the default, so it is public too.
 *
 * A `hostType: go` (or `go-proxy`) host rule with credentials for the module's host is also a declaration that the module is private, as it can't be read without them.
 *
 * @see https://go.dev/ref/mod#private-modules
 */
function isPublicProxy({ url }: GoproxyItem): boolean {
  return trimTrailingSlash(url) === publicGoproxyUrl;
}

function matchesRuleHost(rule: HostRule, url: string): boolean {
  return !rule.matchHost || hostRules.matchesHost(url, rule.matchHost);
}

function hasGoHostRuleCredentials(packageName: string): boolean {
  const url = `https://${packageName}`;
  return [
    ...hostRules.findAll({ hostType: 'go' }),
    ...hostRules.findAll({ hostType: 'go-proxy' }),
  ].some(
    (rule) =>
      matchesRuleHost(rule, url) &&
      [rule.token, rule.password, rule.httpsPrivateKey].some(isNonEmptyString),
  );
}

export function isPublicGoPackage(packageName: string): boolean {
  if (parseNoproxy()?.test(packageName)) {
    return false;
  }

  if (hasGoHostRuleCredentials(packageName)) {
    return false;
  }

  const proxies = parseGoproxy();

  return proxies.every((proxy) => {
    if (proxy.url === 'off' || isPublicProxy(proxy)) {
      return true;
    }
    return proxy.url === 'direct' && proxies.some(isPublicProxy);
  });
}

export function getSourceUrl(
  dataSource?: DataSource | null,
): string | undefined {
  if (dataSource) {
    const { datasource, registryUrl, packageName } = dataSource;

    switch (datasource) {
      case ForgejoTagsDatasource.id:
        return ForgejoTagsDatasource.getSourceUrl(packageName, registryUrl);
      case GiteaTagsDatasource.id:
        return GiteaTagsDatasource.getSourceUrl(packageName, registryUrl);
      case GithubTagsDatasource.id:
        return githubSourceUrl(packageName, registryUrl);
      case GitlabTagsDatasource.id:
        return gitlabSourceUrl(packageName, registryUrl);
      case BitbucketTagsDatasource.id:
        return BitbucketTagsDatasource.getSourceUrl(packageName, registryUrl);
    }
  }

  return undefined;
}

/**
 * Strips the major version suffix (`/v2`, `/v3`, ...) from a Go module path.
 */
export function trimMajorVersionSuffix(packageName: string): string {
  return packageName.replace(regEx(/\/v\d+$/), '');
}

/**
 * Returns the tag prefix (e.g. `service/s3/`) of a Go module located in a subdirectory of its repository, or `null` for a module at the repository root.
 *
 * `repoPath` is the repository's host and path, e.g. `github.com/aws/aws-sdk-go-v2`; a trailing `.git` or slash is ignored.
 *
 * @see https://go.dev/ref/mod#vcs-version
 */
export function getSubmoduleTagPrefix(
  packageName: string,
  repoPath: string,
): string | null {
  const modulePath = trimMajorVersionSuffix(packageName);
  const repoPrefix = `${trimTrailingSlash(repoPath.replace(regEx(/\.git$/), ''))}/`;
  if (!modulePath.startsWith(repoPrefix)) {
    return null;
  }

  return `${modulePath.slice(repoPrefix.length)}/`;
}
