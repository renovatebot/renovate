The best way to lookup Go Modules is using Go proxies.

## GOPROXY settings

This datasource will use default `GOPROXY` settings of `https://proxy.golang.org,direct` if the environment variable is unset.

To override this default and use a different proxy in self-hosted environments, configure `GOPROXY` to an alternative setting in env.

To override this default and stop using any proxy at all, set `GOPROXY` to the value `direct`.

## Pseudo versions

Go proxies return an empty list of versions when queried (`@v/list`) for a package which uses pseudo versions, but return the latest pseudo-version when queried for `@latest`.

If the `@latest` endpoint returns a pseudo-version, and the release list is empty, then this datasource will return the latest pseudo-version as the only release/version for the package.

## Checking for new major releases

When a Go proxy is queried for `@v/list` it returns only versions for v0 or v1 of a package.
Therefore Renovate will also query `@v2/list` just in case there also exists a v2 of the package.
Similarly, if the dependency is already on a higher version such as `v5`, Renovate will check in case higher major versions exist.
You do not need to be worried about any 403/404 responses which result from such checks - they are the only way for Renovate to know if newer major releases exist.

## Release timestamps

A Go proxy reports the commit time of the tagged commit as a version's `Time`, which can be different to when the release first existed.
This inconsistency can lead to `minimumReleaseAge` being applied incorrectly to the Go module's updates.

!!! note
  For modules hosted on GitHub, Renovate will look up the repository's GitHub Releases and git tags, and use whichever of the Release's publication time or the tag's own creation time is later than the timestamp reported by the Go proxy. A Release's publication time takes precedence over a tag's creation time if both exist for the same version.
  <br><br>
  This lookup needs a GitHub token to be configured, and is skipped if the lookup fails, leaving the timestamp reported by the Go proxy in place.
  <br><br>
  Renovate looks up the tags and Releases by name, not by listing all of them. When it fetches the module's versions, it looks up the module's latest version, the highest version of each major version, versions whose Go proxy timestamp is less than 90 days old, and versions without a timestamp. When Renovate later uses a version, it looks up that version as well: each version it considers as an update, which `minimumReleaseAge` checks, and the current version, which `matchCurrentAge` checks. Renovate keeps the results in its package cache for 30 minutes. Once a timestamp is more than 90 days old, it keeps a Release's publication time for 7 days and the time of a tag without a Release for 1 day.
  <br><br>
  Renovate decides whether a module is abandoned from the timestamp of its highest version, unless a lower version has a later timestamp. A lower version which is not the highest version of its major version, and whose Go proxy timestamp is more than 90 days old, keeps the timestamp reported by the Go proxy in that check, even if it was published after the highest version.

For example, this happens when:

- an infrequently updated repository prepares a GitHub Release by creating a draft release
- some time passes, and the maintainers publish the Release
- no new commits are pushed to the release branch (i.e. `main`) in that time

Similarly, a lightweight git tag has no creation time of its own and always matches the commit it points to, but an _annotated_ git tag carries its own, separate creation time that can be later than the commit it points to, even without a GitHub Release ever being published.

## Fallback to direct lookups

If no result is found from Go proxy lookups then Renovate will fall back to direct lookups.
A direct lookup reports the datasource which served it, such as `github-tags` or `git-tags`, as `effectiveDatasource`, which templates and `matchJsonata` can read.
