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

### `rebar.lock` updates

Renovate runs `rebar3 upgrade` to keep `rebar.lock` up to date when it updates a dependency of the `default` profile.
`rebar.lock` only holds the `default` profile, so updates to profile dependencies only change `rebar.config`.

In an [umbrella project](https://rebar3.org/docs/basic_usage/#new-app-or-release), the apps under `apps/` share the `rebar.lock` of the root project.
Renovate finds that lock file and runs `rebar3` in the root directory.

### `lockFileMaintenance`

`lockFileMaintenance=true` runs `rebar3 upgrade --all`, which refreshes every dependency in `rebar.lock`, indirect ones included, to the newest version its constraints allow.

In an umbrella project, lock file maintenance only runs for the root `rebar.config`, because the apps share its `rebar.lock`.

### Default `rangeStrategy=auto` behavior

Renovate's default [`rangeStrategy`](../../../configuration-options.md#rangestrategy) is `"auto"`.
Here is how `"auto"` works with the `rebar` manager:

| Version type             | New version | Old range              | New range after update | What Renovate does                         |
| :----------------------- | :---------- | :--------------------- | :--------------------- | :----------------------------------------- |
| Complex range            | `2.1.0`     | `>= 1.0.0 and < 2.0.0` | `>= 1.0.0 and < 3.0.0` | Widen range to include the new version.    |
| Simple range, in range   | `1.5.0`     | `~> 1.4`               | `~> 1.4`               | Update `rebar.lock` only.                  |
| Simple range, outside it | `2.0.0`     | `~> 1.4`               | `~> 2.0`               | Replace the range and update `rebar.lock`. |
| Exact version            | `2.2.0`     | `2.1.0`                | `== 2.2.0`             | Replace old version with new version.      |

Only `default` profile dependencies are in `rebar.lock`.
Dependencies in other profiles have no locked version, so Renovate updates them in `rebar.config` only.
