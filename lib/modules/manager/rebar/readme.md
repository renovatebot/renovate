The `rebar` manager extracts dependencies from Erlang [rebar3](https://rebar3.org) `rebar.config` files.

It supports the following dependency formats:

- Hex packages: `{cowboy, "~> 2.9"}`, `{cowboy, "2.9.0"}`
- Hex packages with alternate names: `{app, {pkg, hex_name}}`, `{app, "1.0", {pkg, hex_name}}`
- Git dependencies: `{app, {git, "url", {tag, "1.0"}}}`, `{app, {git, "url", {branch, "main"}}}`, `{app, {git, "url", {ref, "abc123"}}}`
- Git subdirectory dependencies: `{app, {git_subdir, "url", {tag, "1.0"}, "path"}}`

Git tags on GitHub and GitLab are looked up with `github-tags` and `gitlab-tags`, other hosts with `git-tags`.
Git dependencies pinned to a `{ref, "sha"}` get digest updates via `git-refs`.
Git dependencies that track a `{branch, "name"}` are skipped.

Top-level dependencies get the `depType` `default`, matching rebar3's name for the base profile.
Dependencies declared under `{profiles, [...]}` are extracted too, using the profile name as their `depType`.
Dependency lists inside `{overrides, [...]}` are not extracted, because they patch the deps of transitive dependencies.

The rebar2-style 3-tuple forms `{app, "1.0", {git, "url", {tag, "1.0"}}}` and `{app, {git, "url"}, [raw]}` are not extracted.
