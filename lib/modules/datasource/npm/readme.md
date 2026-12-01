By default, an error fetching package metadata from `registry.npmjs.org` that would abort a repository run is treated as a failed dependency lookup.
Renovate continues independent updates and skips stale branch pruning for that run.

To abort the repository run on these errors, set `abortOnError` to `true` in a host rule for `registry.npmjs.org`.
See [host rule configuration](../../../configuration-options.md#hostrulesabortonerror).
