Renovate can update [mise configuration files](https://mise.jdx.dev/configuration.html#mise-toml).

### Supported configuration files

Renovate supports all standard mise configuration file patterns:

- `mise.toml`, `.mise.toml`
- `mise/config.toml`, `.mise/config.toml`
- `.config/mise.toml`, `.config/mise/config.toml`, `.config/mise/mise.toml`
- `.rtx.toml` (legacy)
- Environment-specific variants (e.g., `mise.production.toml`, `.mise.dev.toml`)
- Local variants (e.g., `mise.local.toml`, `.mise.local.toml`)

### Supported tool locations

Renovate supports top level [`tools`](https://mise.jdx.dev/configuration.html#tools-dev-tools) and [`tasks.*.tools`](https://mise.jdx.dev/tasks/task-configuration.html#tools) keys.

### Remote task files

Renovate supports remote [git task files](https://mise.jdx.dev/tasks/toml-tasks.html#git) in `tasks.<name>.file`, using the same `git::` forms as for remote `include` entries.
The path may point to any file, not only to TOML files.
`ref` handling, datasources and comment hints work like for remote `include` entries, and the dependencies have the `depType` `task-<name>-file`.
Local paths and plain `http(s)://` URLs without the `git::` prefix have no version and are ignored.

```toml
[tasks.build]
file = "git::https://github.com/org/tasks.git//scripts/build.sh?ref=v1.0.0"

[tasks.lint]
file = "git::ssh://git@gitlab.com/org/tasks.git//lint.sh?ref=0123456789abcdef0123456789abcdef01234567" # v1.0.0
```

### Remote `include` support

Renovate supports the remote forms of the top level [`include`](https://mise.jdx.dev/configuration.html#include) key:

- `git::<https|http|ssh>://<host>/<repo>.git//<path>?ref=<ref>` or `git::git@ssh.dev.azure.com:v3/<org>/<project>/<repo>//<path>?ref=<ref>`: the `ref` is looked up as a Git tag.
  GitHub, GitLab and Bitbucket Cloud repositories use the `github-tags`, `gitlab-tags` and `bitbucket-tags` datasources, other hosts use `git-tags`.
  Entries without a `ref` are skipped, as mise then uses the default branch.
- `oci::<registry>/<repo>[:tag][@sha256:<digest>]`: handled like a Docker image, using the `docker` datasource.

A tag `ref` is updated to the newest tag:

```toml
include = [
  "git::https://github.com/org/cfg.git//mise.toml?ref=v0.5.0",
  "oci::ghcr.io/org/base:1.0",
]
```

#### Pinning to a commit sha

Optionally, a `ref` can be a full or short commit sha, if it has a trailing `# <version>` or `# <branch>` comment.
Renovate updates the sha and the comment:

```toml
include = [
  # tracks tags: the sha and the comment are bumped to the new tag
  "git::https://github.com/org/cfg.git//mise.toml?ref=0123456789abcdef0123456789abcdef01234567", # v0.5.0
  # tracks a branch: the sha is bumped to the head of the branch
  "git::https://gitlab.com/org/cfg.git//mise.toml?ref=0123456789abcdef0123456789abcdef01234567", # main
]
```

- The comment must only contain the version (`# v0.5.0`) or the branch name (`# main`).
- Branches use the `github-digest` datasource for GitHub and `git-refs` for other hosts.
- Sha refs without a usable comment are skipped (`unversioned-reference`).
- Comments of non-sha refs are ignored.
- Only comments of entries in multi-line arrays are read, as the comment of a single-line array can not be assigned to one entry.
- `oci::` entries with a digest but no tag do not support comment hints.

Renovate does not fetch the included files, so the tools they define are not updated.
Remote `include` references are not locked by `mise.lock`.

### Local `include` files

Renovate does not extract the tools of local `include` files, such as `include = ["../toolsets/node.toml"]`, so it only updates them if the file matches the `managerFilePatterns` of the `mise` manager:

```json
{
  "mise": {
    "managerFilePatterns": ["/^toolsets/[^/]+\\.toml$/"]
  }
}
```

mise locks the tools of an included file in the lock file of the config file which includes it.
When Renovate updates a tool in an included file, it also runs `mise lock` for each mise config file that includes it with a relative path and has a lock file.
Templated `include` entries, like `{{config_root}}/toolsets/node.toml`, are not resolved.
This requires `mise` in `allowedUnsafeExecutions`, as safe mode skips `include` entries.
Lock file maintenance updates those lock files through their own config files.

### Lock file support

Renovate supports mise lock files (`mise.lock`).
When a lock file is present:

- Dependencies will have their `lockedVersion` extracted from the lock file
- Renovate can update lock files when dependencies change
- Fuzzy selectors such as `latest`, `lts`, `25`, `25.1`, and `temurin-25` are
  resolved against their locked version and updated in `mise.lock` only
- `latest` remains unbounded; partial selectors remain restricted to their
  major/minor range; `lts` is supported for the core Node.js and Java tools
- Concrete versions such as `25.0.3` retain Renovate's normal source-file
  update behavior
- To keep concrete versions pinned, set `updatePinnedDependencies` to `false`
  in the `mise` manager configuration

  ```json
  {
    "mise": {
      "updatePinnedDependencies": false
    }
  }
  ```

- Lock file maintenance is supported via the `lockFileMaintenance` option. When the `mise` version Renovate runs supports it (see [safe mode](#trust-model-for-lock-file-updates) for how the version is detected), maintenance runs `mise lock --bump`, which advances fuzzy selectors (e.g. `node = "22"`) to the latest matching version rather than only refreshing existing locked versions.

When `mise lock` pins a tool's dependencies in a [native dependency sidecar](https://mise.jdx.dev/dev-tools/mise-lock.html#native-dependency-sidecars) (for example `.mise/locks/npm-prettier/3.3.3/aube-lock.yaml`), Renovate commits the sidecar changes together with the lock file, including new sidecar directories and the removal of ones that `mise lock` deleted.

Renovate recognizes environment-specific lock files:

- `mise.lock` - default lock file
- `mise.local.lock` - local configuration lock file, typically ignored alongside `mise.local.toml`
- `mise.{env}.lock` - environment-specific lock files (e.g., `mise.production.lock`)
- `mise.{env}.local.lock` - environment-specific local lock files, typically ignored alongside `mise.{env}.local.toml`

In a [monorepo](https://mise.jdx.dev/tasks/monorepo.html) whose root config sets `monorepo_root = true` and `[monorepo] lockfile = true`, mise keeps the tools of every project in the root's lock files, so Renovate reads and updates those instead of a lock file beside each project's config.

For more information about mise lock files, see the [mise lock file documentation](https://mise.jdx.dev/dev-tools/mise-lock.html).

### Trust model for lock file updates

Running `mise lock` can execute repository-defined behavior, so Renovate treats mise lockfile refreshes as an unsafe execution.

By default, Renovate runs `mise lock` in [safe mode](https://mise.jdx.dev/configuration/settings.html#safe) (`MISE_SAFE=1`), which needs mise `2026.7.12` or newer.
This path does not need `mise` in [`allowedUnsafeExecutions`](../../../self-hosted-configuration.md#allowedunsafeexecutions).

If the mise version does not support safe mode or cannot be detected, Renovate skips the `mise.lock` update, unless `mise` is in `allowedUnsafeExecutions`.
Extracting and updating the mise config files still works.

#### Allowing Unsafe Executions

Self-hosted administrators can permit these operations by adding "mise" to the global [`allowedUnsafeExecutions`](../../../self-hosted-configuration.md#allowedunsafeexecutions) configuration.
Renovate then runs `mise lock` without safe mode.

Once allowed, Renovate runs mise trust before mise lock when a mise.lock file is present. This exposes the trust step in execution logs and defers trust rules to mise.
When it updates a monorepo root lock file, Renovate also runs `mise trust` on the monorepo root config, because `mise lock` loads it.

In particular:

- an existing `mise.lock` is required
- self-hosted administrators decide whether this unsafe execution is acceptable for their environment

### Tool versions as constraints

Renovate uses the versions of tools which it can install, like `node`, `pnpm`, `python` or `rust`, as [`constraints`](../../../configuration-options.md#constraints) for artifact updates of other managers in the directory tree of the mise config file.
They apply to the directory of the mise config file and its subdirectories, so a `mise.toml` with `rust = "1.90.0"` makes Renovate use Rust `1.90.0` when it updates the `Cargo.lock` of the `Cargo.toml` next to it.
The lookup of new versions does not use them.
For `.config/mise.toml`, `mise/config.toml` and the like, this is the directory which holds the `.config` or `mise` directory.

- The locked version from `mise.lock` is used, otherwise the version in the config file, which is also used if the locked version does not start with it, like mise does
- Versions like `latest`, `lts`, `ref:` or `path:` without a locked version set no constraint, as do partial versions like `3.12` for tools whose versioning reads them as a single version, and versions with a suffix like `1.17.3-otp-27`; they still hide the version of the tool in a mise config file of a parent directory, like mise does
- A branch which updates the version of a tool uses the new version for the other updates in the same branch
- Only the top level `tools` are used, not `tasks.*.tools`
- Only mise TOML config files are used, not `.tool-versions` files, which belong to the [`asdf`](../asdf/index.md) manager
- Environment-specific config files like `mise.production.toml` are ignored, while all files in `.config/mise/conf.d` are used, like mise does
- A mise config file in a deeper directory takes precedence over one in a parent directory, and within a directory the [order of mise](https://github.com/jdx/mise/blob/02d59ef93faf219319cccac23249501e8763e2da/src/config/mod.rs#L2530-L2608) applies, like `mise.local.toml` over `mise.toml`
- `constraints` from the Renovate config take precedence, as do constraints which the manager detects itself, like `packageManager` in a `package.json`, unless the mise version is within them, like `20.11.0` within an `engines` range of `>=18`, or `9.12.0` within the `>=9` which Renovate reads from the `lockfileVersion` of a `pnpm-lock.yaml`

### Eclipse Temurin versions

Renovate looks up `java` versions with the `temurin-` prefix (for example `temurin-21.0.13+9.0.LTS` or `temurin-jre-21.0.13+9.0.LTS`) in [mise-java](https://mise-java.jdx.dev/), the catalog that mise installs Java from.
This way Renovate proposes the version names that mise can install, including out-of-band releases like `21.0.13.1+2.0.LTS`.
These dependencies have the package name `temurin-jdk` or `temurin-jre`, so package rules that should apply to them need to match those names, for example `"matchPackageNames": ["java-jdk", "temurin-jdk"]`.

Renovate takes the versions from the Linux x86_64 list of mise-java.
Some versions have a different name on other platforms, and mise on those platforms cannot install the Linux name.
For example, Java 27.0.1 is `27.0.1+0` on Linux x86_64 but `27.0.1.0.2+1` on macOS aarch64.
If you run mise on another platform, set the platform with a package rule, for example for macOS on Apple silicon:

```json
{
  "packageRules": [
    {
      "matchPackageNames": ["temurin-jdk"],
      "overridePackageName": "temurin-jdk?os=macosx&architecture=aarch64"
    }
  ]
}
```

### Renovate only updates primary versions

Renovate's `mise` manager is designed to automatically update the _first_ (primary) version listed for each tool in the `mise.toml` file.

Secondary or fallback versions require manual updates.

#### Example

Given a `mise.toml` entry like:

```toml
[tools]
erlang = ["23.3", "22.0"]
```

Renovate will update `"23.3"` (the primary version) but will not touch `"22.0"` (the fallback version).

The same applies when the array items are inline tables:

```toml
[tools]
rust = [
  { version = "1.98.1", components = "clippy,rustfmt" },
  { version = "nightly-2026-07-12", profile = "minimal" },
]
```

Renovate will update `"1.98.1"` and read backend options such as `version_prefix` or `tag_regex` from that first item only.

#### Why can Renovate only update primary versions?

To maintain consistency and reliability, Renovate opts to only manage the _first_ listed version.

- Fallback versions can often be older versions of a tool that are known to work and are there as a backup.

This follows the same workflow that Renovate's `asdf` manager uses.

### Short names support

Renovate uses the [mise registry](https://mise.jdx.dev/registry.html) to resolve tool short names to their appropriate datasource.

Where possible, Renovate will automagically support tools from the mise registry (via `mise registry --json`).

This means that any tool in the mise registry that has a supported backend (e.g. `aqua`, `github`, `cargo`) should be automatically supported by Renovate.

#### Adding new tool support

If a tool you need is not yet in the mise registry, add it upstream to [mise](https://mise.jdx.dev/registry.html).
Once Renovate syncs its registry data, the tool will be supported automatically, as long as it is in a backend that Renovate supports.

For tools that need a custom datasource mapping (e.g. core tools like `node`, `python`), you can create a PR to extend Renovate's `mise` manager directly.

If you want to add support for other tools' short names to `mise`, you can create a PR to extend Renovate's `asdf` manager, which indirectly helps Renovate's `mise` manager as well.
Even if the tool does not use the `asdf` backend in the registry, the short names added to the `asdf` manager will still be used in the `mise` manager.

This may no longer be necessary now we automagically add support via the tools that the mise registry advertises.

### Backends support

Renovate's `mise` manager supports the following [backends](https://mise.jdx.dev/dev-tools/backends/):

- [`core`](https://mise.jdx.dev/core-tools.html)
- [`asdf`](https://mise.jdx.dev/dev-tools/backends/asdf.html)
- [`aqua`](https://mise.jdx.dev/dev-tools/backends/aqua.html)
- [`cargo`](https://mise.jdx.dev/dev-tools/backends/cargo.html)
- [`conda`](https://mise.jdx.dev/dev-tools/backends/conda.html)
- [`gem`](https://mise.jdx.dev/dev-tools/backends/gem.html)
- [`github`](https://mise.jdx.dev/dev-tools/backends/github.html)
- [`gitlab`](https://mise.jdx.dev/dev-tools/backends/gitlab.html)
- [`go`](https://mise.jdx.dev/dev-tools/backends/go.html)
- [`npm`](https://mise.jdx.dev/dev-tools/backends/npm.html)
- [`pipx`](https://mise.jdx.dev/dev-tools/backends/pipx.html)
- [`pypi`](https://mise.jdx.dev/dev-tools/backends/pypi.html)
- [`spm`](https://mise.jdx.dev/dev-tools/backends/spm.html)
- [`ubi`](https://mise.jdx.dev/dev-tools/backends/ubi.html)
- [`vfox`](https://mise.jdx.dev/dev-tools/backends/vfox.html)

#### Limitations

Renovate's `mise` manager does not support the following tool syntax:

- `asdf` and `vfox` plugins
  e.g. `asdf:mise-plugins/asdf-yarn` or `vfox:version-fox/vfox-elixir`
  Short names with backends like `asdf:yarn` or `vfox:elixir` are supported if the short names (`yarn`, `elixir`) are supported.

- `aqua` packages with `http` [package type](https://aquaproj.github.io/docs/reference/registry-config/#package-types).
  However if the short name using `aqua` backend is supported by Renovate, it will be updated.
  e.g. [`aqua:helm/helm`](https://github.com/aquaproj/aqua-registry/blob/main/pkgs/helm/helm/registry.yaml) is not supported, but `helm` or `aqua:helm` is supported.

- `aqua` packages with [`version_filter`](https://aquaproj.github.io/docs/reference/registry-config/version-prefix).
  We do not read the aqua registry itself, so we cannot support this feature.
  If some packages using `version_filter` like [`aqua:biomejs/biome`](https://github.com/aquaproj/aqua-registry/blob/main/pkgs/biomejs/biome/registry.yaml) are not updated or updated incorrectly, set `extractVersion` in the Renovate config manually like below.

  ```json
  {
    "packageRules": [
      {
        "matchDepNames": ["aqua:biomejs/biome"],
        "extractVersion": "cli/(?<version>.+)"
      }
    ]
  }
  ```

- Some of `ubi` backend tools with [`tag_regex`](https://mise.jdx.dev/dev-tools/backends/ubi.html#ubi-uses-weird-versions) option.
  The `tag_regex` option is used as `extractVersion`, but the regex engines are not the same between mise and Renovate.
  If the version is not updated or updated incorrectly, override `extractVersion` manually in the Renovate config.

- Some of `github` backend tools with [`version_prefix`](https://mise.jdx.dev/dev-tools/backends/github.html) option.
  The `version_prefix` option is converted to `extractVersion` by escaping special regex characters.
  If the version is not updated or updated incorrectly, override `extractVersion` manually in the Renovate config.

- Renovate will prefer the `github:` backend over other backends, if using the tool definition from the mise registry

### Supported default registry tool short names

<!-- Autogenerate in https://github.com/renovatebot/renovate -->
