---
title: Self-Hosted configuration
description: Self-Hosted configuration usable in config file, CLI or environment variables
---

# Self-Hosted configuration options

Only use these configuration options when you _self-host_ Renovate.

Do _not_ put the self-hosted config options listed on this page in your "repository config" file (`renovate.json` for example), because Renovate will ignore those config options, and may also create a config error issue.

The config options below _must_ be configured in the admin config, so in either an environment variable, CLI option, or a special file like `config.js`.

!!! note
  Renovate supports `JSONC` for `.json` files and any config files without file extension (e.g. `.renovaterc`).

For information about how to configure Renovate with a `config.js` see the [Using `config.js` documentation](./getting-started/running.md#using-configjs).

!!! tip
  This documentation corresponds with the JSON schema in [`docs.renovatebot.com/renovate-global-schema.json`](renovate-global-schema.json), and any [inherited config options](./config-overview.md#inherited-config) are also present in [`docs.renovatebot.com/renovate-inherited-schema.json`](renovate-inherited-schema.json).

Please also see [Self-Hosted Experimental Options](./self-hosted-experimental.md).

!!! note
  Config options with `type=string` are always non-mergeable, so `mergeable=false`.

## `allowCustomCrateGitRegistries`

## `allowCustomJuliaRegistries`

## `allowPlugins`

## `allowScripts`

## `allowShellExecutorForPostUpgradeCommands`

Enabling this allows `postUpgradeTasks`' `commands` to execute as if they are in a shell.

This takes effect if you are using shell semantics, such as:

```json {title="allowShellExecutorForPostUpgradeCommands=true will allow this to run as expected" configType=global}
{
  "postUpgradeTasks": {
    "commands": ["echo '...' > go.mod", "go mod tidy || true"],
    "fileFilters": ["**/*.go"],
    "executionMode": "branch"
  }
}
```

This will not affect calling a script like:

```json {title="allowShellExecutorForPostUpgradeCommands=true will have not effect" configType=global}
{
  "postUpgradeTasks": {
    "commands": ["bash .scripts/post-yarn-update.sh"],
    "fileFilters": ["yarn.lock", "**/*.js"],
    "executionMode": "update"
  }
}
```

!!! warning
  This has the risk of arbitrary environment variable access or additional command execution.
  It is very likely this will be susceptible to these risks, even if you allowlist (via `allowedCommands`),
  as there may be special characters included in the given commands that can be leveraged

## `allowedCommands`

A list of regular expressions that decide which commands in `postUpgradeTasks` are allowed to run.

If you are using a template command, the regular expression should match the final resolved value.
If this list is empty then no tasks will be executed.

For example:

```json {configType=global}
{
  "allowedCommands": ["^tslint --fix$", "^tslint --[a-z]+$"]
}
```

This configuration option was formerly known as `allowedPostUpgradeCommands`.

## `allowedEnv`

Administrators can allow users to configure custom environment variables within repo config.
Only environment variables matching the list will be accepted in the [`env`](./configuration-options.md#env) configuration.

Examples:

```json title="renovate.json"
{
  "env": {
    "SOME_ENV_VARIABLE": "some_value",
    "EXTRA_ENV_NAME": "value"
  }
}
```

The above would require `allowedEnv` to be configured similar to the following:

```js title="config.js"
module.exports = {
  allowedEnv: ['SOME_ENV_*', 'EXTRA_ENV_NAME'],
};
```

`allowedEnv` values can be exact match header names, glob patterns, or regex patterns.
For more details on the syntax and supported patterns, see Renovate's [String Pattern Matching documentation](./string-pattern-matching.md).

!!! note
  `allowedEnv` constrains what a repository, and the presets it extends, may set - it does not constrain you, the self-hosted administrator.
  <br>
  The `env` you set in your own config is always applied, as is any `env` set by a preset you chose to `extends`, whether in your global config or in a `repositories[]` entry.
  <br>
  A repository can override one of your environment variables only where its name is in the `allowedEnv` allowlist.
  <br>
  A repository could override an allowlisted environment variable's value to the empty string, which may or may not disable it, depending on how the tool(s) that consume that environment variable respond.
  Where the name is not permitted by `allowedEnv`, the self-hosted administrator's value is always used.

## `allowedHeaders`

`allowedHeaders` can be useful when a registry uses a authentication system that is not covered by Renovate's default credential handling in `hostRules`.
By default, all headers starting with "X-" are allowed.
If needed, you can allow additional headers with the `allowedHeaders` option.
Any set `allowedHeaders` overrides the default "X-" allowed headers, so you should include them in your config if you wish for them to remain allowed.
The `allowedHeaders` config option takes an array of minimatch-compatible globs or re2-compatible regex strings.
For more details on this syntax see Renovate's [string pattern matching documentation](./string-pattern-matching.md).

`allowedHeaders` constrains what a repository, and the presets it extends, may set - it does not constrain you, the self-hosted administrator.

The `headers` you set in your own `hostRules` - whether in your global config or in a `repositories[]` entry - are always applied, regardless of `allowedHeaders`, as is any `headers` set by a preset a `repositories[]` entry chose to `extends`.

!!! note
  This does not (yet) extend to a preset your global config itself chooses to `extends` when no `repositories[]` entry is involved: those `headers` are still constrained by `allowedHeaders`, unlike the equivalent case for `env`.

Where more than one of your own rules matches a request, the `headers` of the most specific rule are used, and replace those of the broader rules it matched alongside.
So to keep a header away from a host that a broader rule of yours also matches, give that host a rule of its own which sets `headers`.
Whichever of your `headers` that leaves for a request are then applied over any a repository set, and always with the value you set: a repository's `hostRules` - or those of a preset it extends - can neither stop one of them being sent, nor replace its value, and can only set a header name of its own where it is permitted by `allowedHeaders`.

Examples:

| Example header | Kind of pattern  | Explanation                                 |
| -------------- | ---------------- | ------------------------------------------- |
| `/X/`          | Regex            | Any header with `x` anywhere in the name    |
| `!/X/`         | Regex            | Any header without `X` anywhere in the name |
| `X-*`          | Global pattern   | Any header starting with `X-`               |
| `X`            | Exact match glob | Only the header matching exactly `X`        |

```json {configType=global}
{
  "allowedHeaders": ["X-Auth-Token"],
  "hostRules": [
    {
      "matchHost": "https://domain.com/all-versions",
      "headers": {
        "X-Auth-Token": "secret"
      }
    }
  ]
}
```

Or with custom `allowedHeaders`:

```js title="config.js"
module.exports = {
  allowedHeaders: ['custom-header'],
};
```

## `allowedUnsafeExecutions`

This should be configured to a list of commands which are allowed to be run automatically as part of a dependency upgrade.

This is a separate class of commands that could be executed compared to [`allowedCommands`](#allowedcommands), or package managers that are controlled with [`allowScripts=true`](#allowscripts) and [`ignoreScripts=false`](./configuration-options.md#ignorescripts), where seemingly "safe" commands can result in code execution.
As there is a security risk of running these commands automatically when a dependency upgrades, self hosted implementations need to explicitly declare which commands are permitted for their installation.
For more details of where this may be found, see ["Trusting Repository Developers"](./security-and-permissions.md#trusting-repository-developers).

Allowed options:

| Option          | Description                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------- |
| `bazelModDeps`  | Allows the `bazel mod deps` when perfoming bazelisk or bazel-module updates.                  |
| `goGenerate`    | Allows the `goGenerate` `postUpdateOption` to run after a go mod update.                      |
| `gradleWrapper` | Allows using `./gradlew` or `gradle.bat` when performing updates with Gradle.                 |
| `mavenWrapper`  | Allows using `./mvnw` or `mvnw.cmd` when performing updates with the Maven Wrapper.           |
| `mise`          | Allows running any `mise` commands, for instance `mise lock` when updating `mise.lock` files. |
| `pixi`          | Allows running `pixi lock` when updating `pixi.lock` files (`pixi` and `pep621` managers).    |

## `autodiscover`

When you enable `autodiscover`, by default, Renovate runs on _every_ repository that the Renovate account can access.
You can limit which repositories Renovate can access by using the `autodiscoverFilter` config option.

## `autodiscoverFilter`

You can use this option to filter the list of repositories that the Renovate account can access through `autodiscover`.
The pattern matches against the organization/repo path.

This option supports an array of minimatch-compatible globs or RE2-compatible regex strings.
For more details on this syntax see Renovate's [string pattern matching documentation](./string-pattern-matching.md).

If you set multiple filters, then the matches of each filter are added to the overall result.

If you use an environment variable or the CLI to set the value for `autodiscoverFilter`, then commas `,` within filters are not supported.
Commas will be used as delimiter for a new filter.

```
# DO NOT use commas inside the filter if your are using env or cli variables to configure it.
RENOVATE_AUTODISCOVER_FILTER="/MyOrg/{my-repo,foo-repo}"


# in this example you can use regex instead
RENOVATE_AUTODISCOVER_FILTER="/MyOrg\/(my|foo)-repo/"
```

**Minimatch**:

The configuration:

```json {configType=global}
{
  "autodiscoverFilter": ["my-org/*", "!my-org/old-*"]
}
```

Glob patterns are case-insensitive.

**Regex**:

All text inside the start and end `/` will be treated as a regular expression.
If using negations, all repositories except those who match the regex are added to the result:

```json {configType=global}
{
  "autodiscoverFilter": ["/project/.*/", "!/project/old-/"]
}
```

## `autodiscoverNamespaces`

You can use this option to autodiscover projects in specific namespaces (a.k.a. groups/organizations/workspaces).
In contrast to `autodiscoverFilter` the filtering is done by the platform and therefore more efficient.

For example:

```json {configType=global}
{
  "platform": "gitlab",
  "autodiscoverNamespaces": ["a-group", "another-group/some-subgroup"]
}
```

!!! note
  On Gitea/Forgejo, you cannot use `autodiscoverTopics` together with `autodiscoverNamespaces` because both platforms do not support this.
  Topics are preferred and `autodiscoverNamespaces` will be ignored when you configure `autodiscoverTopics` on Gitea/Forgejo.

## `autodiscoverProjects`

You can use this option to filter the list of autodiscovered repositories by project names.
This feature is useful for users who want Renovate to only work on repositories within specific projects or exclude certain repositories from being processed.

```json {title="Example for Bitbucket" configType=global}
{
  "platform": "bitbucket",
  "autodiscoverProjects": ["a-group", "!another-group/some-subgroup"]
}
```

The `autodiscoverProjects` config option takes an array of minimatch-compatible globs or RE2-compatible regex strings.
For more details on this syntax see Renovate's [string pattern matching documentation](./string-pattern-matching.md).

## `autodiscoverRepoOrder`

The order method for autodiscover server side repository search.

> If multiple `autodiscoverTopics` are used resulting order will be per topic not global.

## `autodiscoverRepoSort`

The sort method for autodiscover server side repository search.

Platform supported sort options:

| Platform       | Supported sort options                      |
| -------------- | ------------------------------------------- |
| GitLab         | `created_at`, `updated_at`, `id`            |
| Forgejo, Gitea | `alpha`, `created`, `updated`, `size`, `id` |

> If multiple `autodiscoverTopics` are used resulting order will be per topic not global.

## `autodiscoverTopics`

Some platforms allow you to add tags, or topics, to repositories and retrieve repository lists by specifying those
topics. Set this variable to a list of strings, all of which will be topics for the autodiscovered repositories.

For example:

```json {configType=global}
{
  "autodiscoverTopics": ["managed-by-renovate"]
}
```

## `baseDir`

By default Renovate uses a temporary directory like `/tmp/renovate` to store its data.
You can override this default with the `baseDir` option.

For example:

```json {configType=global}
{
  "baseDir": "/my-own-different-temporary-folder"
}
```

## `bbUseDevelopmentBranch`

By default, Renovate will use a repository's "main branch" (typically called `main` or `master`) as the "default branch".

Configuring this to `true` means that Renovate will detect and use the Bitbucket [development branch](https://support.atlassian.com/bitbucket-cloud/docs/branch-a-repository/#The-branching-model) as defined by the repository's branching model.

If the "development branch" is configured but the branch itself does not exist (e.g. it was deleted), Renovate will fall back to using the repository's "main branch". This fall back behavior matches that of the Bitbucket Cloud web interface.

## `binarySource`

Renovate often needs to use third-party tools in its PRs, like `npm` to update `package-lock.json` or `go` to update `go.sum`.

Renovate supports three possible ways to access those tools:

- `global`: Uses pre-installed tools, e.g. `npm` installed via `npm install -g npm`.
- `install` (default): Downloads and installs tools at runtime if running in a [Containerbase](https://github.com/containerbase/base) environment, otherwise falls back to `global`
- `hermit`: Uses the [Hermit](https://github.com/cashapp/hermit) tool installation approach.

If you are running Renovate in an environment where runtime download and install of tools is not possible then you should use the "full" image.

If you are building your own Renovate image, e.g. by installing Renovate using `npm`, then you will need to ensure that all necessary tools are installed globally before running Renovate so that `binarySource=global` will work.

!!! warning
  The usage of `binarySource=docker` is deprecated, and [will be removed in the future](https://github.com/renovatebot/renovate/issues/40747).

We also have a deprecated `docker` mode.

For this to work, `docker` needs to be installed and the Docker socket available to Renovate.

If you are using this mode, and cannot migrate to `binarySource=install`, [please provide feedback in this Discussion](https://github.com/renovatebot/renovate/discussions/40742).

## `cacheDir`

By default Renovate stores cache data in a temporary directory like `/tmp/renovate/cache`.
Use the `cacheDir` option to override this default.

The `baseDir` and `cacheDir` option may point to different directories.
You can use one directory for the repo data, and another for the cache data.

For example:

```json {configType=global}
{
  "baseDir": "/my-own-different-temporary-folder",
  "cacheDir": "/my-own-different-cache-folder"
}
```

## `cacheHardTtlMinutes`

This experimental feature configures the physical lifetime of cache entries.
Renovate internally uses two types of Time-to-Live (TTL) for its cache:

- **Soft TTL (logical):** When a cache entry's soft TTL expires, Renovate tries to refresh the data from the upstream source.
- **Hard TTL (physical):** When a cache entry's hard TTL expires, Renovate permanently removes the data from the cache.

This two-level cache expiry is used for:

1. [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching) with `ETag`, `Last-Modified`, and `If-Modified-Since` headers
2. `getReleases` and `getDigest` datasource methods, i.e. the package release data

If an upstream request fails, Renovate can still use stale data from the cache as long as its hard TTL has not expired.

The `cacheHardTtlMinutes` option lets you configure the hard TTL.
Set this to a non-zero value, the recommended minimum is 60 (one hour).

If the soft TTL for a cache entry is longer than the hard TTL, Renovate uses the soft TTL value for both.
The soft TTL is hard-coded but can be overridden with [`cacheTtlOverride`](./self-hosted-configuration.md#cachettloverride).

**Example:**

The `npm` datasource has a default soft TTL of 15 minutes.
When `cacheHardTtlMinutes` is set, for example to 60, Renovate will use the stale `npm` data in the following ways:

- The `ETag` from the cached result is used in new requests. If the upstream server returns a `304 Not Modified` response, the cached data is revalidated and used.
- If an error occurs when querying the `npmjs` registry, Renovate will use the stale data from the cache as long as it has been cached for less than 60 minutes.

## `cachePrivatePackages`

In the self-hosted setup, use option to enable caching of private packages to improve performance.

## `cacheTtlOverride`

Use this key-value map to override the default package cache TTL values for a specific namespace.
This object contains pairs of namespaces and their corresponding TTL values in minutes.

Internally, Renovate has the notion of soft TTL and hard TTL.
In some contexts they are equal, but when they differ, this option overrides the soft TTL.
See [`cacheHardTtlMinutes`](./self-hosted-configuration.md#cachehardttlminutes) for more information.

You can use:

- **Exact matches**: Direct namespace names
- **Glob patterns**: Wildcards like `datasource-*` or `*`
- **Regex patterns**: Regular expressions like `/^datasource-/`

Priority order:

1. Exact namespace matches take highest priority
2. If no exact match, the longest (most specific) matching pattern wins

Example:

```json {configType=global}
{
  "cacheTtlOverride": {
    "datasource-rubygems": 120,
    "datasource-*": 60,
    "datasource-{crate,go}": 90,
    "/^changelog-/": 45,
    "*": 30
  }
}
```

In this example:

- `datasource-rubygems` gets 120 minutes (exact match - highest priority)
- `datasource-crate` and `datasource-go` get 90 minutes (matches `datasource-{crate,go}` - longest pattern)
- `datasource-hex` gets 60 minutes (matches `datasource-*` - shorter pattern)
- `changelog-github-release` gets 45 minutes (matches `/^changelog-/` regex)
- `preset` gets 30 minutes (matches `*` wildcard - shortest pattern)

Namespaces of special interest follow the pattern `datasource-{datasource}`.
When releases for a datasource are fetched, they are stored in this namespace.
Whether caching is enabled for a particular datasource depends on whether it is private or caching is forced with [`cachePrivatePackages`](./self-hosted-configuration.md#cacheprivatepackages).

Other valid cache namespaces are as follows:

<!-- Autogenerate cache-namespaces -->

## `checkedBranches`

This array will allow you to set the names of the branches you want to rebase/create, as if you selected their checkboxes in the Dependency Dashboard issue.

!!! warning
  When using `checkedBranches`, Renovate treats this as you, the self-hosted administrator, consenting to any updates the given branch introduces.
  This can lead to branches that have not yet passed their `internalChecksFilter` / `minimumReleaseAge` to be created.
  <br>
  There is [not currently](https://github.com/renovatebot/renovate/issues/45668) a way to control this.
  <!-- TODO: #45668 -->

It has been designed with the intention of being run on one repository, in a one-off manner, e.g. to "force" the rebase of a known existing branch.
It is highly unlikely that you should ever need to add this to your permanent global config.

Example: `renovate --checked-branches=renovate/chalk-4.x renovate-reproductions/checked` will rebase the `renovate/chalk-4.x` branch in the `renovate-reproductions/checked` repository.

## `configFileNames`

A list of filenames where repository config can be stored.

This list does not replace the existing list of default config filenames used internally, instead these filenames are prepended to the list.

Example:

```json {configType=global}
{
  "configFileNames": ["myrenovate.json"]
}
```

!!! note
  If you want renovate to use a custom filename for the onboarding branch you also need to change the [`onboardingConfigFileName`](#onboardingconfigfilename).

## `configValidationError`

If enabled, config validation errors will be reported as errors instead of warnings, and Renovate will exit with a non-zero exit code.

This applies to the repo configuration and any resolved `extends` presets - any validation issues in that resolved configuration will also abort the repository run.
Leave this disabled if your repositories extend presets you do not control, as a problem introduced by a preset would then stop Renovate from running against your repository.

!!! note
  Violations of sensitive configuration options, like those governed by [`allowedEnv`](#allowedenv) and [`allowedHeaders`](#allowedheaders), will **always** abort the repository, regardless of the `configValidationError` setting.

## `containerbaseDir`

This directory is used to cache downloads when `binarySource=docker` or `binarySource=install`.

Use this option if you need such downloads to be stored outside of Renovate's regular cache directory (`cacheDir`).

## `customEnvVariables`

This configuration will be applied after all other environment variables so you can use it to override defaults.

!!! warning
  Do not configure any secret values directly into `customEnvVariables` because they may be logged to stdout.
  Instead, configure them into `secrets` first so that they will be redacted in logs.

If configuring secrets in to `customEnvVariables`, take this approach:

```js
{
  secrets: {
    SECRET_TOKEN: process.env.SECRET_TOKEN,
  },
  customEnvVariables: {
    SECRET_TOKEN: '{{ secrets.SECRET_TOKEN }}',
  },
}
```

The above configuration approach will mean the values are redacted in logs like in the following example:

```
         "secrets": {"SECRET_TOKEN": "***********"},
         "customEnvVariables": {"SECRET_TOKEN": "{{ secrets.SECRET_TOKEN }}"},
```

## `deleteAdditionalConfigFile`

If set to `true` Renovate tries to delete the additional self-hosted config file after reading it.

The process that runs Renovate must have the correct permissions to delete the additional config file.

!!! tip
  You can tell Renovate where to find your config file with the `RENOVATE_ADDITONAL_CONFIG_FILE` environment variable.

## `deleteConfigFile`

If set to `true` Renovate tries to delete the self-hosted config file after reading it.

The process that runs Renovate must have the correct permissions to delete the config file.

!!! tip
  You can tell Renovate where to find your config file with the `RENOVATE_CONFIG_FILE` environment variable.

## `detectGlobalManagerConfig`

The purpose of this config option is to allow you (as an administrator) to configure manager-specific files such as a global `.npmrc` file, instead of configuring it in Renovate config.

This config option is disabled by default because it may prove surprising or undesirable for some users who do not expect Renovate to go into their home directory and import registry or credential information.

Currently this config option is supported for the `npm` manager only - specifically the `~/.npmrc` file.
If found, it will be imported into `config.npmrc` with `config.npmrcMerge` set to `true`.

## `detectHostRulesFromEnv`

The format of the environment variables must follow:

- `RENOVATE_` prefix (at the moment this prefix optional, but usage of prefix will be required in the future)
- Datasource name (e.g. `NPM`, `PYPI`) or Platform name (only `GITHUB`)
- Underscore (`_`)
- `matchHost` (note: only domains or subdomains are supported - not `https://` URLs or anything with forward slashes)
- Underscore (`_`)
- Field name (`TOKEN`, `USERNAME`, `PASSWORD`, `HTTPSPRIVATEKEY`, `HTTPSCERTIFICATE`, `HTTPSCERTIFICATEAUTHORITY`)

Hyphens (`-`) in datasource or host name must be replaced with double underscores (`__`).
Periods (`.`) in host names must be replaced with a single underscore (`_`).

!!! note
  You cannot use these prefixes with the `detectHostRulesFromEnv` config option: `npm_config_`, `npm_lifecycle_`, `npm_package_`.
  In addition, platform host rules will only be picked up when `matchHost` is supplied.

### npmjs registry token example

`NPM_REGISTRY_NPMJS_ORG_TOKEN=abc123`:

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "npm",
      "matchHost": "registry.npmjs.org",
      "token": "abc123"
    }
  ]
}
```

### GitLab Tags username/password example

`GITLAB__TAGS_CODE__HOST_COMPANY_COM_USERNAME=bot GITLAB__TAGS_CODE__HOST_COMPANY_COM_PASSWORD=botpass123`:

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "gitlab-tags",
      "matchHost": "code-host.company.com",
      "username": "bot",
      "password": "botpass123"
    }
  ]
}
```

### Datasource and credentials only

You can skip the host part, and use only the datasource and credentials.

`DOCKER_USERNAME=bot DOCKER_PASSWORD=botpass123`:

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "docker",
      "username": "bot",
      "password": "botpass123"
    }
  ]
}
```

### Platform with https authentication options

`GITHUB_SOME_GITHUB__ENTERPRISE_HOST_HTTPSCERTIFICATE=certificate GITHUB_SOME_GITHUB__ENTERPRISE_HOST_HTTPSPRIVATEKEY=private-key GITHUB_SOME_GITHUB__ENTERPRISE_HOST_HTTPSCERTIFICATEAUTHORITY=certificate-authority`:

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "github",
      "matchHost": "some.github-enterprise.host",
      "httpsPrivateKey": "private-key",
      "httpsCertificate": "certificate",
      "httpsCertificateAuthority": "certificate-authority"
    }
  ]
}
```

## `dockerChildPrefix`

Adds a custom prefix to the default Renovate sidecar Docker containers name and label.

For example, if you set `dockerChildPrefix=myprefix_` then the final container created from the `ghcr.io/renovatebot/base-image` is:

- called `myprefix_sidecar` instead of `renovate_sidecar`
- labeled `myprefix_child` instead of `renovate_child`

!!! note
  Dangling containers are only removed when Renovate runs again with the same prefix.

## `dockerCliOptions`

You can use `dockerCliOptions` to pass Docker CLI options to Renovate's sidecar Docker containers.

For example, `{"dockerCliOptions": "--memory=4g"}` will add a CLI flag to the `docker run` command that limits the amount of memory Renovate's sidecar Docker container can use to 4 gigabytes.

Read the [Docker Docs, configure runtime resource constraints](https://docs.docker.com/config/containers/resource_constraints/) to learn more.

## `dockerMaxPages`

If set to an positive integer, Renovate will use this value as the maximum page number.
Setting a different limit is useful for registries that ignore the `n` parameter in Renovate's query string and thus only return 50 tags per page.

## `dockerSidecarImage`

By default Renovate pulls the sidecar Docker containers from `ghcr.io/renovatebot/base-image`.
You can use the `dockerSidecarImage` option to override this default.

Say you want to pull a custom image from `ghcr.io/your_company/sidecar`.
You would put this in your configuration file:

```json {configType=global ignoreConfigWarnings=true}
{
  "dockerSidecarImage": "ghcr.io/your_company/sidecar"
}
```

Now when Renovate pulls a new `sidecar` image, the final image is `ghcr.io/your_company/sidecar` instead of `ghcr.io/renovatebot/base-image`.

## `dockerUser`

Override default user and group used by Docker-based tools.
The user-id (UID) and group-id (GID) must match the user that executes Renovate.

Read the [Docker run reference](https://docs.docker.com/engine/reference/run/#user) for more information on user and group syntax.
Set this to `1001:1002` to use UID 1001 and GID 1002.

```json {title="Setting UID to 1001 and GID to 1002" configType=global ignoreConfigWarnings=true}
{
  "dockerUser": "1001:1002"
}
```

If you use `binarySource=docker|install` read the section below.

If you need to change the Docker user please make sure to use the root (`0`) group, otherwise you will get in trouble with missing file and directory permissions.
Like this:

```
> export RENOVATE_DOCKER_USER="$(id -u):0" # 500:0 (username:root)
```

## `dryRun`

Use `dryRun` to preview the behavior of Renovate in logs, without making any changes to the repository files.

You can choose from the following behaviors for the `dryRun` config option:

- `null`: Default behavior - Performs a regular Renovate run including creating/updating/deleting branches and PRs
- `"extract"`: Performs a very quick package file scan to identify the extracted dependencies
- `"lookup"`: Performs a package file scan to identify the extracted dependencies and updates available
- `"full"`: Performs a dry run by logging messages instead of creating/updating/deleting branches and PRs

Information provided mainly in debug log level.

## `encryptedWarning`

Use this if you want to stop supporting `encrypted` configuration capabilities but want to warn users first to migrate.

If set to a string value, Renovate will log warnings with the `encryptedWarning` text, meaning the message will be visible to users such as on the Dependency Dashboard.

## `endpoint`

## `executionTimeout`

Default execution timeout in minutes for child processes Renovate creates.
If this option is not set, Renovate will fallback to 15 minutes.

## `exitCodeForErrors`

Set `exitCodeForErrors` to `true` to exit with a code that says _which_ kind of error ended the repository run.
The groups are the exported error constants in [`lib/constants/error-messages.ts`](https://github.com/renovatebot/renovate/blob/HEAD/lib/constants/error-messages.ts):

| Exit code | Repository result                                                            |
| --------- | ---------------------------------------------------------------------------- |
| `0`       | Success, or a `RepositoryErrors` result                                      |
| `1`       | Renovate logged an error, but no repository ended in one of the states below |
| `2`       | Renovate could not parse its own configuration                               |
| `3`       | `SystemErrors`                                                               |
| `4`       | `PlatformErrors`                                                             |
| `5`       | `ConfigErrors`                                                               |
| `6`       | `TemporaryErrors`                                                            |
| `7`       | External host error, lockfile error, or missing API credentials              |
| `8`       | Unknown error                                                                |

Codes `3` to `8` take precedence over `1`, so a repository that ends in one of those states sets the exit code even if errors were logged as well.
Renovate still exits `1` when no repository ended in an error state but something was logged at error level, such as a failed changelog fetch during an otherwise successful run.

The results in `RepositoryErrors` map to `0`, because they mean the repository is disabled, archived, empty and so on, and not that the run failed.

When Renovate runs against multiple repositories, the exit code comes from the first repository that ended in an error state.
Renovate still processes the remaining repositories.

The exit code a repository maps to is always logged in the `Repository finished` message, even when this option is disabled.

## `exposeAllEnv`

To keep you safe, Renovate only passes a limited set of environment variables to package managers.
If you must expose all environment variables to package managers, you can set this option to `true`.

!!! warning
  Always consider the security implications of using `exposeAllEnv`!
  Secrets and other confidential information stored in environment variables could be leaked by a malicious script, that enumerates all environment variables.

Set `exposeAllEnv` to `true` only if you have reviewed, and trust, the repositories which Renovate runs against.
Alternatively, you can use the [`customEnvVariables`](./self-hosted-configuration.md#customenvvariables) config option to handpick a set of variables you need to expose.

Setting this to `true` also allows for variable substitution in `.npmrc` files.

## `force`

This object is used as a "force override" when you need to make sure certain configuration overrides whatever is configured in the repository.
For example, forcing a null (no) schedule to make sure Renovate raises PRs on a run even if the repository itself or its preset defines a schedule that is currently inactive.

In practice, it is implemented by converting the `force` configuration into a `packageRule` that matches all packages.

## `forceCli`

This is set to `true` by default, meaning that any settings (such as `schedule`) take maximum priority even against custom settings existing inside individual repositories.
It will also override any settings in `packageRules`.

## `forkCreation`

This configuration lets you disable the runtime forking of repositories when running in "fork mode".

Usually you will need to keep this as the default `true`, and only set to `false` if you have some out of band process to handle the creation of forks.

## `forkOrg`

This configuration option lets you choose an organization you want repositories forked into when "fork mode" is enabled.
It must be set to a GitHub Organization name and not a GitHub user account.
When set, "allow edits by maintainers" will be false for PRs because GitHub does not allow this setting for organizations.

This can be used if you are migrating from user-based forks to organization-based forks.

If you have set a `forkOrg` then Renovate will:

1. Check if a fork exists in the preferred organization before checking it exists in the fork user's account
1. If no fork exists: it will be created in the `forkOrg`, not the user account

## `forkToken`

If this value is configured then Renovate:

- forks the target repository into the account that owns the PAT
- keep this fork's default branch up-to-date with the target

Renovate will then create branches on the fork and opens Pull Requests on the parent repository.

!!! note
  Forked repositories will always be skipped when `forkToken` is set, even if `includeForks` is true.

## `gitNoVerify`

Controls when Renovate passes the `--no-verify` flag to `git`.
The flag can be passed to `git commit` and/or `git push`.
Read the documentation for [git commit --no-verify](https://git-scm.com/docs/git-commit#Documentation/git-commit.txt---no-verify) and [git push --no-verify](https://git-scm.com/docs/git-push#Documentation/git-push.txt---no-verify) to learn exactly what each flag does.
To learn more about Git hooks, read the [Pro Git 2 book, section on Git Hooks](https://git-scm.com/book/en/v2/Customizing-Git-Git-Hooks).

## `gitPrivateKey`

This is a private PGP or SSH key for signing Git commits.

For PGP, it should be an armored private key, so the type you get from running `gpg --export-secret-keys --armor 92066A17F0D1707B4E96863955FEF5171C45FAE5 > private.key`.
Replace the newlines with `\n` before adding the resulting single-line value to your self-hosted config.

!!! note
  The private key cannot be protected with a passphrase if running in a headless environment. Renovate will not be able to handle entering the passphrase.

It will be loaded _lazily_.
Before the first commit in a repository, Renovate will:

1. Run `gpg import` (if you have not before) when using PGP
1. Run `git config user.signingkey`, `git config commit.gpgsign true` and `git config gpg.format`
1. Run `git config push.gpgSign if-asked` when using PGP with Gerrit

The `git` commands are run locally in the cloned repo instead of globally.
This reduces the chance of unintended consequences with global Git configs on shared systems.

## `gitPrivateKeyPassphrase`

Passphrase for the `gitPrivateKey` when the private key is protected with a passphrase.

Currently supported for SSH keys only.
When provided, Renovate will automatically decrypt the SSH private key during the signing process.

!!! note
  Passphrases are not yet supported for GPG keys. If you provide a passphrase for a GPG key, it will be ignored and a warning will be logged.

!!! warning
  Store this value securely as it provides access to decrypt your private key. Consider using environment variables or secure secret management systems rather than storing it in plain text configuration files.

## `gitTimeout`

To handle the case where the underlying Git processes appear to hang, configure the timeout with the number of milliseconds to wait after last received content on either `stdOut` or `stdErr` streams before sending a `SIGINT` kill message.

## `gitUrl`

Override the default resolution for Git remote, e.g. to switch GitLab from HTTPS to SSH-based.

Possible values:

- `default`: use HTTPS URLs provided by the platform for Git
- `ssh`: use SSH URLs provided by the platform for Git
- `endpoint`: ignore URLs provided by the platform and use the configured endpoint directly

!!! note
  On GitHub, `default` and `endpoint` are equivalent: both build the HTTPS URL from the configured endpoint with credentials embedded.
  `ssh` uses the repository's `sshUrl` and authenticates via SSH key.
  In fork mode (`forkToken` set with `forkCreation`), `ssh` applies to both the fork's working URL and the upstream URL.

## `githubTokenWarn`

By default, Renovate logs and displays a warning when the `RENOVATE_GITHUB_COM_TOKEN` is not set.
By setting `githubTokenWarn` to `false`, Renovate suppresses these warnings on Pull Requests, etc.
Disabling the warning is helpful for self-hosted environments that cannot access the `github.com` domain, because the warning is useless in these environments.

## `globalExtends`

Unlike the `extends` field, which is passed through unresolved to be part of repository config, any presets in `globalExtends` are resolved immediately as part of global config.
Use the `globalExtends` field if your preset has any global-only configuration options, such as the list of repositories to run against.

Use the `extends` field instead of this if, for example, you need the ability for a repository config (e.g. `renovate.json`) to be able to use `ignorePresets` for any preset defined in global config.

!!! note
  Renovate applies your own `hostRules`, `internalHostAccess`, `platform` and `endpoint` when it fetches `globalExtends` presets.
  A `globalExtends` preset on an internal host is judged like any other preset, so a scoped `allowInternal` grant permits it.
  The `hostRules`, `internalHostAccess` and `secrets` set inside a `globalExtends` preset do not apply when Renovate fetches that preset, or the presets it extends.

!!! warning
  Renovate resolves `globalExtends` before it initializes the platform, so it does not have the platform `token` yet.
  To fetch a private `globalExtends` preset, including a `local>` preset, add a `hostRules` entry with the credentials for its host.

## `goEnvFromHostRules`

Set to `true` to derive the `GOPROXY`, `GONOPROXY` and `GONOSUMDB` environment variables from your host rules, if you have not set them yourself.
Read the [Go Modules docs](./golang.md#deriving-go-environment-variables-from-host-rules) to learn more.

## `hostRules`

These `hostRules` fields are only allowed in self-hosted config, and are ignored (or rejected with a config error) if set in repository config or a preset.
See [`hostRules`](./configuration-options.md#hostrules) for the rest of the available fields.

When Renovate prepares outgoing HTTP traffic, it considers:

> could this outbound HTTP call lead to configuration being included? (i.e. it is part of an `extends`, but _not_ part of i.e. `customDatasources`)

If it is, Renovate treats it more cautiously, alongside the current configuration for [`internalHostAccess`](./self-hosted-configuration.md#internalhostaccess).

| Could request become config | `internalHostAccess` setting | Host being requested                                                    | Result                   | How to allow traffic                                                                                                       |
| --------------------------- | ---------------------------- | ----------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Yes                         | `internalHostAccess=block`   | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| Yes                         | `internalHostAccess=block`   | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| Yes                         | `internalHostAccess=block`   | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Blocked                  | Create a host rule setting `allowInternal=true`, scoped with a `hostType` or a URL-prefix `matchHost`                      |
| No                          | `internalHostAccess=block`   | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| No                          | `internalHostAccess=block`   | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| No                          | `internalHostAccess=block`   | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Blocked                  | Create a host rule naming the host with `matchHost` (trusted<sup>1</sup>), or one setting `allowInternal=true`             |
| Yes                         | `internalHostAccess=warn`    | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| Yes                         | `internalHostAccess=warn`    | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| Yes                         | `internalHostAccess=warn`    | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Allowed, with a WARN log | Create a host rule setting `allowInternal=true`, scoped with a `hostType` or a URL-prefix `matchHost`<sup>2</sup>          |
| No                          | `internalHostAccess=warn`    | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| No                          | `internalHostAccess=warn`    | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| No                          | `internalHostAccess=warn`    | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Allowed, with a WARN log | Create a host rule naming the host with `matchHost` (trusted<sup>1</sup>), or one setting `allowInternal=true`<sup>2</sup> |
| Yes                         | `internalHostAccess=allow`   | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| Yes                         | `internalHostAccess=allow`   | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| Yes                         | `internalHostAccess=allow`   | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Allowed, no warning      | Already allowed - no host rule needed                                                                                      |
| No                          | `internalHostAccess=allow`   | `https://docs.renovatebot.com`                                          | Allowed                  |                                                                                                                            |
| No                          | `internalHostAccess=allow`   | `169.254.169.254`                                                       | Blocked                  | Not possible                                                                                                               |
| No                          | `internalHostAccess=allow`   | `http://172.16.1.5:8081/artifactory/repo/internal-presets/default.json` | Allowed, no warning      | Already allowed - no host rule needed                                                                                      |

<sup>1</sup>: a "trusted" host rule is one that is configured by the self-hosted administrator

<sup>2</sup>: under `internalHostAccess=warn`, the request is allowed either way - the host rule only silences the WARN log, it is not required for the request to go through

### `hostRules.allowInternal`

As seen above, specifying `allowInternal` is required when Renovate interacts with private addresses, and is dependent on how [`internalHostAccess`](./self-hosted-configuration.md#internalhostaccess) is configured.

If a host is being used i.e. in a `customDatasources` or a `registryUrl` configuration, then an _implicit_ grant is sufficient.
For instance, if the self-hosted configuration authenticates to a private Artifactory deployment:

```json {configType=global}
{
  "hostRules": [
    {
      "matchHost": "http://172.16.1.5:8081/artifactory",
      "username": "renovate-user",
      "password": "{{ secrets.ARTIFACTORY_PASSWORD }}"
    }
  ]
}
```

!!! warning
  An implicit grant does not depend on the rule carrying credentials.
  _Any_ host rule in your own configuration whose `matchHost` matches the host grants internal access to it, even a rule that only sets something like `timeout` or `concurrentRequestLimit`.
  This means that when you upgrade, the `hostRules` you already have silently become internal-access grants for the hosts they name.

If there are hosts that you do not want Renovate to access, it is worth explicitly blocking them with:

```json {configType=global}
{
  "hostRules": [
    {
      "matchHost": "http://localhost:8500/v1/flags/",
      "allowInternal": false
    }
  ]
}
```

Setting `allowInternal=false` is also how you keep a rule you need for another reason - credentials, for instance - without it granting internal access to the host it names.

It is recommended to use a URL-prefix `matchHost` (as above) over a bare hostname when permitting loopback addresses, so that only the intended service - and not everything else running on the same host - becomes reachable.
Include the port in that prefix for the same reason.
A bare hostname `matchHost` also matches every subdomain of that host, so prefer a URL prefix whenever you want the grant to stay narrow.

If a host is being used i.e. in an `extends`, an _explicit_ grant is required to permit fetching that configuration.
This covers HTTP presets, and `npm:` presets - whose registry a repository can point at any host with its own `npmrc`.
The grant must be deliberately scoped, by setting `allowInternal` on a rule with a `hostType`, or on one with a URL-prefix `matchHost`:

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "preset",
      "matchHost": "https://config-server.corp/renovate-presets/",
      "allowInternal": true
    },
    {
      "hostType": "npm",
      "matchHost": "https://registry.corp/",
      "allowInternal": true
    }
  ]
}
```

The first rule permits HTTP presets from that server, the second `npm:` presets from that registry.

!!! note
  A URL-form `matchHost` is scoped enough on its own, so a `hostType` is not required.
  A rule such as `{ "matchHost": "http://10.1.2.3", "allowInternal": true }` therefore permits config-fetching requests - such as HTTP presets - to that URL prefix, and not only lookups.
  A bare hostname such as `{ "matchHost": "10.1.2.3", "allowInternal": true }` is not scoped, and permits lookups only.

Cloud instance-metadata endpoints are always blocked, and cannot be permitted with this field.

## `httpCacheTtlDays`

This option sets the number of days that Renovate will cache HTTP responses.
The default value is 90 days.
Value of `0` means no caching.

!!! warning
  When you set `httpCacheTtlDays` to `0`, Renovate will remove the cached HTTP data.

## `ignorePrAuthor`

This is usually needed if someone needs to migrate the account Renovate runs as, including from the Mend Renovate app to self-hosted.
An additional use case is for GitLab users of project or group access tokens who need to rotate them.

If `ignorePrAuthor` is configured to true, it means Renovate will fetch the entire list of repository PRs instead of optimizing to fetch only those PRs which it created itself.
You should only want to enable this if you are changing the account Renovate runs as (e.g. from `@old-bot` to `@new-bot`) and want `@new-bot` to find and update any existing PRs created by `@old-bot`.

Setting this field to `true` in Github or GitLab will also mean that all Issues will be fetched instead of only those by Renovate itself.

## `includeMirrors`

By default, Renovate does not autodiscover repositories that are mirrors.

Change this setting to `true` to include repositories that are mirrors as Renovate targets.

## `inheritConfig`

When you enable this option, Renovate will look for the `inheritConfigFileName` file in the `inheritConfigRepoName` repository before processing a repository, and read this in as config.

If the repository is in a nested organization or group on a supported platform such as GitLab, such as `topGroup/nestedGroup/projectName` then Renovate will look in `topGroup/nestedGroup/renovate-config`.

If `inheritConfig` is `true` but the inherited config file does _not_ exist then Renovate will proceed without warning.
If the file exists but cannot be parsed, then Renovate will raise a config warning issue and abort the job.

The inherited config may include all valid repository config and these config options:
<!-- Autogenerate inheritConfigSupport-list -->

This way organizations can change/control the default behavior, like whether configs are required and how repositories are onboarded.

Configured `hostRules` in inherited config are treated as if they are repository configuration, when applying precedence and whether [`internalHostAccess`](#internalhostaccess) can be configured.
If you trust each organization onboarded to this Renovate deployment to be able to specify at an organization level whether they should be able to access internal hosts, you can set [`inheritConfigTrusted=true`](#inheritconfigtrusted).

We disabled `inheritConfig` in the Mend Renovate app to avoid wasting millions of API calls per week.
This is because each `404` response from the GitHub API due to a missing org inherited config counts as a used API call.
We will add a smart/dynamic approach in future, so that we can selectively enable `inheritConfig` per organization.

## `inheritConfigFileName`

Change this setting if you want Renovate to look for a different file name within the `inheritConfigRepoName` repository.
You may use nested files, for example: `"some-dir/config.json"`.

## `inheritConfigRepoName`

Change this setting if you want Renovate to look in an alternative repository for the inherited config.
The repository must be on the same platform and endpoint, and Renovate's token must have `read` permissions to the repository.

## `inheritConfigStrict`

By default Renovate will silently (debug log message only) ignore cases where `inheritConfig=true` but no inherited config is found.
When you set `inheritConfigStrict=true` then Renovate will abort the run and raise a config error if Renovate cannot find the inherited config.

!!! warning
  Only set this config option to `true` if _every_ organization has an inherited config file _and_ you want to make sure Renovate _always_ uses that inherited config.

## `inheritConfigTrusted`

!!! warning
  Only set this to `true` if everyone who can push to the `inheritConfigRepoName` repositories are trusted to control these additional settings.
  This trust is transitive: `hostRules` defined in any preset the inherited config `extends` are trusted at the same level, so everyone who can change those preset sources must be trusted too.
  If you are running a multi-tenant platform, it is recommended you leave this disabled.

### Host Rules

By default, `hostRules` in inherited config are treated like a repository's own: they may carry credentials or headers, but they cannot grant access to internal hosts.

This is because the `inheritConfigRepoName` repository is controlled by each organization's administrators, rather than the self-hosted administrators themselves.
As this repository is outside of the self-hosted administrator's control, there may be looser access control than may be wanted on the repository and its ability to provide settings, and so an additional level of opt-in trust is required.

If you opt in by setting `inheritConfigTrusted=true`, this will permit the inherited config to set `hostRules`:

- set [`allowInternal`](#hostrulesallowinternal), which is otherwise a fatal config error there
- implicitly permit an internal host by naming it in a rule's `matchHost` - whether or not the rule carries credentials - the same way the self-hosted config's `hostRules` do

A self-hosted administrator's configuration still takes precedence for:

- specifying `allowInternal`, allowing you to "veto" access to any hosts
- `headers`, which are applied last
- `enabled`, which cannot be overridden by inherited config
- inherited config still cannot change [`internalHostAccess`](#internalhostaccess), or any other option that is not marked `inheritConfigSupport`

Inherited config cannot permit the hosts of its own `extends` presets, whatever this option is set to: those presets are resolved before its `hostRules` are registered.
A preset that inherited config extends from an internal host still needs a grant in global config.

Trust does however extend to the `hostRules` defined _in_ those presets: once the inherited config's `extends` are resolved, the `hostRules` they contribute are registered at the same inherited trust level, as if the inherited config had defined them itself.

## `internalHostAccess`

Controls whether Renovate may make HTTP requests to internal hosts: loopback, RFC1918 private ranges, link-local, carrier-grade NAT, IPv6 unique-local, and similar special-use addresses.
This applies whether the URL names an IP address directly, or a hostname which resolves to one, and covers redirects too.

- `warn` (default): requests to internal hosts are permitted, but each request that `block` would refuse is logged as a warning
- `block`: requests to internal hosts are refused, unless the host is your configured platform `endpoint`, or is permitted by a `hostRule` in your own (self-hosted administrator) configuration
- `allow`: requests to internal hosts are permitted, and not logged

The default will become `block` in a future major release, so treat the warnings as the work to do before then.
Hosted platforms, such as the Mend Renovate app, may run with `block` regardless of this setting.

!!! warning
  `allow` is a migration escape hatch, and we plan to remove it in a future major release.
  After that, every internal host Renovate should reach needs a `hostRules` entry permitting it, and there is no way to silence the warnings in bulk.
  Use the time before then to add those grants, rather than to keep `allow` set.

The policy applies no matter where the URL came from - repository configuration such as `extends` presets or `registryUrls`, package file contents, or your own configuration - if Renovate should be able to reach an internal host, you need to permit it with a `hostRule` rather than setting `allow`.

For most deployments there is nothing to do: internal registries nearly always already have a `hostRules` entry carrying their credentials, which permits them implicitly, and so are never warned about.
Hosts without one only need naming:

```json {configType=global}
{
  "hostRules": [
    { "matchHost": "artifactory.corp" },
    {
      "hostType": "preset",
      "matchHost": "https://config-server.corp/renovate-presets/",
      "allowInternal": true
    }
  ]
}
```

The first rule permits an internal registry the same way a credentialed rule would, and the second deliberately permits fetching HTTP presets from an internal host.
Anything whose response becomes configuration - HTTP presets, and `npm:` presets - always requires such an explicit, scoped [`allowInternal`](#hostrulesallowinternal) grant, even for a host your other rules already permit.

Once your grants are in place and the warnings have stopped, set `internalHostAccess=block` to enforce the policy today, rather than waiting for the default to change.
Set `internalHostAccess=allow` only as a temporary escape hatch while you work out which hosts to permit.

If you manage `hostRules` centrally through [`inheritConfig`](#inheritconfig), those rules do not grant anything by default, because that repository is the organization's rather than yours.
Either opt into trusting them with [`inheritConfigTrusted=true`](#inheritconfigtrusted), or move the rules for internal hosts into your own global config or a `repositories[]` entry.

Cloud instance-metadata endpoints (such as `169.254.169.254`, `169.254.170.2` and `metadata.google.internal`) are **always** blocked, regardless of `internalHostAccess`' setting, as Renovate's HTTP layer never has a legitimate reason to request them.
This does not affect Renovate's cloud environment detection or cloud SDK authentication, which do not use Renovate's HTTP layer - see [`useCloudMetadataServices`](#usecloudmetadataservices).

If you run Renovate behind a proxy (`HTTP_PROXY` or `HTTPS_PROXY`), the proxy resolves the target hostname, so Renovate cannot check the address it actually connects to.
Renovate still checks the URL itself and every redirect target, and resolves the hostname up front as a best-effort check, but as the proxy resolves the name again the two answers can differ - such as with DNS rebinding, or split-horizon DNS.
Renovate lets the request through when it cannot resolve the hostname itself, which is common in locked-down proxy environments.
Restrict what your proxy may reach with egress controls on the proxy, for defense in depth.

## `logContext`

`logContext` is included with each log entry only if `logFormat="json"` - it is not included in the pretty log output.
If left as default (null), a random short ID will be selected.

## `mergeConfidenceDatasources`

This feature is applicable only if you have an access token for Mend's Merge Confidence API.

If set, Renovate will query the merge-confidence JSON API only for datasources that are part of this list.
Otherwise, it queries all the supported datasources (check default value).

Example:

```js
module.exports = {
  mergeConfidenceDatasources: ['npm'],
};
```

## `mergeConfidenceEndpoint`

This feature is applicable only if you have an access token for Mend's Merge Confidence API.

If set, Renovate will retrieve Merge Confidence data by querying this API.
Otherwise, it will use the default URL, which is <https://developer.mend.io/>.

If you use the Mend Renovate Enterprise Edition (Renovate EE) and:

- have a static merge confidence token that you set via `MEND_RNV_MC_TOKEN`
- _or_ set `MEND_RNV_MC_TOKEN` to `auto`

Then you must set this variable at the _server_ and the _workers_.

But if you have specified the token as a [`matchConfidence`](configuration-options.md#packagerulesmatchconfidence) `packageRule`, you only need to set this variable at the _workers_.

This feature is in private beta.

## `migratePresets`

Use this if you have repositories that extend from a particular preset, which has now been renamed or removed.
This is handy if you have a large number of repositories that all extend from a particular preset which you want to rename, without the hassle of manually updating every repository individually.
Use an empty string to indicate that the preset should be ignored rather than replaced.

Example:

```js
module.exports = {
  migratePresets: {
    '@company': 'local>org/renovate-config',
  },
};
```

In the above example any reference to the `@company` preset will be replaced with `local>org/renovate-config`.

!!! tip
  Combine `migratePresets` with `configMigration` if you'd like your config migrated by PR.

## `onboarding`

Only set this to `false` if all three statements are true:

- You have configured Renovate entirely on the admin side (e.g. empty `renovate.json` in repositories)
- You want to run Renovate on every repository Renovate has access to
- You want to skip all onboarding PRs

## `onboardingAutoCloseAge`

Maximum number of days after which Renovate will stop trying to onboard the repository, and will close any existing onboarding PRs.

By default this option is set to `null`.

## `onboardingBranch`

!!! note
  This setting is independent of `branchPrefix`.

For example, if you configure `branchPrefix` to be `renovate-` then you'd still have the onboarding PR created with branch `renovate/configure` until you configure `onboardingBranch=renovate-configure` or similar.
If you have an existing Renovate installation and you change `onboardingBranch` then it is possible that you will get onboarding PRs for repositories that had previously closed the onboarding PR unmerged.

## `onboardingCommitMessage`

If `commitMessagePrefix` or `semanticCommits` values are set then they will be prepended to the commit message using the same logic that is used for adding them to non-onboarding commit messages.

## `onboardingConfig`

By default, the onboarding config extends the `config:recommended` preset.

Renovate will merge your configured `onboardingConfig` with its defaults, so if you would prefer to not use this preset, you will need configuration like so:

```js
module.exports = {
  onboardingConfig: {
    // ensure that the default `onboardingConfig` does not merge with ours
    extends: [],

    // custom configuration
    minimumReleaseAge: '1 day',
  },
};
```

## `onboardingConfigFileName`

If set to one of the valid [config file names](./configuration-options.md), the onboarding PR will create a configuration file with the provided name instead of `renovate.json`.
Falls back to `renovate.json` if the name provided is not valid.

!!! note
  If you want renovate to use a custom filename for the onboarding branch you need add allow that filename using the [`configFileNames`](#configfilenames) option.

## `onboardingNoDeps`

The default `auto` setting is converted to `disabled` if `autodiscoverRepositories` is `true`, or converted to `enabled` if false.

In other words, the default behavior is:

- If you run Renovate on discovered repositories then it will skip onboarding those without dependencies detected, but
- If you run Renovate on _specific_ repositories then Renovate will onboard all such repositories even if no dependencies are found

## `onboardingPrTitle`

If you have an existing Renovate installation and you change the `onboardingPrTitle`: then you may get onboarding PRs _again_ for repositories with closed non-merged onboarding PRs.
This is similar to what happens when you change the `onboardingBranch` config option.

## `onboardingRebaseCheckbox`

## `optimizeForDisabled`

When this option is `true`, Renovate will do the following during repository initialization:

1. Try to fetch the default config file (e.g. `renovate.json`)
1. Check if the file contains `"enabled": false`
1. If so, skip cloning and skip the repository immediately

If `onboardingConfigFileName` is set, that file name will be used instead of the default.

If the file exists and the config is disabled, Renovate will skip the repo without cloning it.
Otherwise, it will continue as normal.

`optimizeForDisabled` can make initialization quicker in cases where most repositories are disabled, but it uses an extra API call for enabled repositories.

A second, advanced, use also exists when the global config has `extends: [":disableRenovate"]`.
In that case, Renovate searches the repository config file for any of these configurations:

- `extends: [":enableRenovate"]`
- `ignorePresets: [":disableRenovate"]`
- `enabled: true`

If Renovate finds any of the above configurations, it continues initializing the repository.
If not, then Renovate skips the repository without cloning it.

## `password`

## `persistRepoData`

Set this to `true` if you want Renovate to persist repo data between runs.
The intention is that this allows Renovate to do a faster `git fetch` between runs rather than `git clone`.
It also may mean that ignored directories like `node_modules` can be preserved and save time on operations like `npm install`.

## `platform`

## `prCacheSyncMaxPages`

Maximum number of pages to fetch when syncing the pull request cache.

## `prCommitsPerRunLimit`

Parameter to reduce CI load.
CI jobs are usually triggered by these events: pull-request creation, pull-request update, automerge events.
Set as an integer.
Default is no limit.

## `presetCachePersistence`

When this feature is enabled, resolved presets will be cached in Renovate's package cache, enabling reuse across multiple repositories.

TTL is 15 minutes by default, and it is adjustable in [cacheTtlOverride](#cachettloverride).

!!! warning
  Doing so improves efficiency because shared presets do not need to be reloaded/resolved for every repository, however it also means that private presets can be "leaked" between repositories.
  You should only enable this when all repositories are trusted, such as a corporate environment.

## `privateKey`

This private key is used to decrypt config files.

The corresponding public key can be used to create encrypted values for config files.
If you want a UI to encrypt values you can put the public key in a HTML page similar to <https://app.renovatebot.com/encrypt>.

To create the PGP key pair with GPG use the following commands:

- `gpg --full-generate-key` and follow the prompts to generate a key. Name and email are not important to Renovate, and do not configure a passphrase. Use a 4096bit key.

<details><summary>key generation log</summary>

```
❯ gpg --full-generate-key
gpg (GnuPG) 2.2.24; Copyright (C) 2020 Free Software Foundation, Inc.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Please select what kind of key you want:
   (1) RSA and RSA (default)
   (2) DSA and Elgamal
   (3) DSA (sign only)
   (4) RSA (sign only)
  (14) Existing key from card
Your selection? 1
RSA keys may be between 1024 and 4096 bits long.
What keysize do you want? (3072) 4096
Requested keysize is 4096 bits
Please specify how long the key should be valid.
         0 = key does not expire
      <n>  = key expires in n days
      <n>w = key expires in n weeks
      <n>m = key expires in n months
      <n>y = key expires in n years
Key is valid for? (0)
Key does not expire at all
Is this correct? (y/N) y

GnuPG needs to construct a user ID to identify your key.

Real name: Renovate
Email address: renovate@whitesourcesoftware.com
Comment:
You selected this USER-ID:
    "Renovate <renovate@whitesourcesoftware.com>"

Change (N)ame, (C)omment, (E)mail or (O)kay/(Q)uit? O

gpg: key 0649CC3899F22A66 marked as ultimately trusted
gpg: revocation certificate stored as '/Users/rhys/.gnupg/openpgp-revocs.d/794B820F34B34A8DF32AADB20649CC3899F22A66.rev'
public and secret key created and signed.

pub   rsa4096 2021-09-10 [SC]
      794B820F34B34A8DF32AADB20649CEXAMPLEONLY
uid                      Renovate <renovate@whitesourcesoftware.com>
sub   rsa4096 2021-09-10 [E]
```

</details>

!!! note
  If you use GnuPG `v2.4` (or newer) to generate the key, then you must disable `AEAD` preferences.
  This is needed to allow Renovate to decrypt the encrypted values.

<details><summary>key edit log</summary>

```bash
❯ gpg --edit-key renovate@whitesourcesoftware.com
gpg> showpref
[ultimate] (1). Renovate <renovate@whitesourcesoftware.com>
     Cipher: AES256, AES192, AES, 3DES
     AEAD: OCB, EAX
     Digest: SHA512, SHA384, SHA256, SHA224, SHA1
     Compression: ZLIB, BZIP2, ZIP, Uncompressed
     Features: MDC, AEAD, Keyserver no-modify

gpg> setpref AES256 AES192 AES 3DES SHA512 SHA384 SHA256 SHA224 SHA1 ZLIB BZIP2 ZIP
Set preference list to:
     Cipher: AES256, AES192, AES, 3DES
     AEAD:
     Digest: SHA512, SHA384, SHA256, SHA224, SHA1
     Compression: ZLIB, BZIP2, ZIP, Uncompressed
     Features: MDC, Keyserver no-modify
Really update the preferences? (y/N) y
gpg> save
```

</details>

- Copy the key ID from the output (`794B820F34B34A8DF32AADB20649CEXAMPLEONLY` in the above example) or run `gpg --list-secret-keys` if you forgot to take a copy
- Run `gpg --armor --export-secret-keys YOUR_NEW_KEY_ID > renovate-private-key.asc` to generate an armored (text-based) private key file
- Run `gpg --armor --export YOUR_NEW_KEY_ID > renovate-public-key.asc` to generate an armored (text-based) public key file

The private key should then be added to your Renovate global config (either using `privateKeyPath` or exporting it to the `RENOVATE_PRIVATE_KEY` environment variable).
The public key can be used to replace the existing key in <https://app.renovatebot.com/encrypt> for your own use.

!!! note "Base64 Encoding Support"
  Renovate supports base64-encoded private keys for easier handling in environment variables or configuration files.
  Simply provide the base64-encoded version of your private key, and Renovate will automatically detect and decode it.
  This works for both GPG and SSH private keys.

Any PGP-encrypted secrets must have a mandatory organization/group scope, and optionally can be scoped for a single repository only.
The reason for this is to avoid "replay" attacks where someone could learn your encrypted secret and then reuse it in their own Renovate repositories.
Instead, with scoped secrets it means that Renovate ensures that the organization and optionally repository values encrypted with the secret match against the running repository.

!!! note
  You could use public key encryption with earlier versions of Renovate.
  We deprecated this approach and removed the documentation for it.
  If you are _still_ using public key encryption then we recommend that you use private keys instead.

## `privateKeyOld`

Use this field if you need to perform a "key rotation" and support more than one keypair at a time.
Decryption with this key will be tried after `privateKey`.

If you are migrating from the legacy public key encryption approach to use a PGP key, then move your legacy private key from `privateKey` to `privateKeyOld` and then put your new PGP private key in `privateKey`.
Doing so will mean that Renovate will first try to decrypt using the PGP key but fall back to the legacy key and try that next.

You can remove the `privateKeyOld` config option once all the old encrypted values have been migrated, or if you no longer want to support the old key and let the processing of repositories fail.

!!! note
  Renovate now logs a warning whenever repositories use non-PGP encrypted config variables.

## `privateKeyPath`

Used as an alternative to `privateKey`, if you want the key to be read from disk instead.

## `privateKeyPathOld`

Used as an alternative to `privateKeyOld`, if you want the key to be read from disk instead.

## `processEnv`

Used to set environment variables through the configuration file instead of using actual environment variables.

Example:

```json {configType=global}
{
  "processEnv": {
    "AWS_ACCESS_KEY_ID": "AKIAIOSFODNN7EXAMPLE",
    "AWS_SECRET_ACCESS_KEY": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    "AWS_DEFAULT_REGION": "us-west-2"
  }
}
```

!!! note

- All values must be provided as strings, e.g., `"true"` instead of `true`
- Only supported in file configuration (not via CLI or environment).

## `productLinks`

Override this object if you want to change the URLs that Renovate links to, e.g. if you have an internal forum for asking for help.

## `rebaseAllOpenBranches`

It has been designed with the intention of being run on one repository, in a one-off manner, e.g. to "force" the rebase of all open PRs.
It is highly unlikely that you should ever need to add this to your permanent global config.

Example: `renovate --rebase-all-open-branches=true renovate-reproductions/checked` will rebase all open PRs in the `renovate-reproductions/checked` repository.

## `redisPrefix`

If this value is set then Renovate will prepend this string to the name of all Redis cache entries used in Renovate.
It is only used if `redisUrl` is configured.

## `redisSentinelName`

Name of the primary monitored by Redis Sentinel, as configured with `sentinel monitor`.
Required when [`redisUrl`](#redisurl) uses `redis+sentinel://` or `rediss+sentinel://`.
Sentinel discovers the current primary and follows failovers; cache reads and writes use the primary, not replicas.

## `redisSentinelNodes`

Additional Sentinel seed addresses, besides the first seed in [`redisUrl`](#redisurl).
Use `host:port` strings, or `[IPv6-address]:port` for IPv6.
If the port is omitted, it defaults to `26379`.
Do not include URL schemes, credentials, database paths, queries, or fragments.

Providing multiple seeds allows Renovate to connect when one Sentinel is unavailable.
The client also discovers other Sentinels automatically.
Addresses advertised by Sentinel must be reachable from Renovate.

## `redisSentinelPassword`

Password for authenticating to Sentinel servers.
This is separate from the Redis primary's credentials in [`redisUrl`](#redisurl).
Redis credentials are not automatically sent to Sentinel.
Prefer setting `RENOVATE_REDIS_SENTINEL_PASSWORD` instead of passing a password on the command line.

## `redisSentinelTls`

Override whether connections to Sentinel use TLS.
When unset, Sentinel connections follow [`redisUrl`](#redisurl): `redis+sentinel://` uses plaintext and `rediss+sentinel://` uses TLS.
This option affects only Sentinel connections, not connections to the Redis primary.
For example, `rediss+sentinel://` with `redisSentinelTls: false` uses plaintext Sentinel discovery and TLS to Redis.

TLS uses Node.js's trusted CAs, with server certificate and hostname verification enabled.
Server certificates must be valid for the addresses advertised by Sentinel.
Custom certificate-file and mTLS configuration for Sentinel is not supported.

## `redisSentinelUsername`

ACL username for authenticating to Sentinel servers.
Use together with [`redisSentinelPassword`](#redissentinelpassword) when Sentinel requires an ACL user.
For password-only authentication, leave the username unset.

All `redisSentinel*` options are global-only and require a Sentinel-mode [`redisUrl`](#redisurl).
They can also be configured through the corresponding `RENOVATE_REDIS_SENTINEL_*` environment variables and `--redis-sentinel-*` CLI flags.

## `redisUrl`

If this value is set then Renovate will use Redis for its global cache instead of the local file system.
The global cache is used to store lookup results (e.g. dependency versions and changelogs) between repositories and runs.

For non encrypted connections,

Example URL structure: `redis://[[username]:[password]]@localhost:6379/0`.

For TLS/SSL-enabled connections, use rediss prefix

Example URL structure: `rediss://[[username]:[password]]@localhost:6379/0`.

Renovate also supports connecting to Redis clusters as well. In order to connect to a cluster, provide the connection string using the `redis+cluster` or `rediss+cluster` schema as appropriate.

Example URL structure: `redis+cluster://[[username]:[password]]@redis.cluster.local:6379/0`

For Redis Sentinel, use `redis+sentinel://` or `rediss+sentinel://` and configure the monitored primary's name:

```json {configType=global}
{
  "redisUrl": "redis+sentinel://sentinel-1.example.com:26379/0",
  "redisSentinelName": "mymaster",
  "redisSentinelNodes": [
    "sentinel-2.example.com:26379",
    "sentinel-3.example.com:26379"
  ],
  "redisPrefix": "renovate:"
}
```

In Sentinel mode, the URL host and port identify the first Sentinel seed, not the Redis primary.
The default Sentinel port is `26379`.
The URL's username/password authenticate to the discovered Redis primary, and its path selects the Redis database (default `0`).
Percent-encode reserved characters in URL credentials.
Use [`redisSentinelUsername`](#redissentinelusername) and [`redisSentinelPassword`](#redissentinelpassword) for separate Sentinel authentication.

## `reportFormatting`

This option only applies when [`reportType`](#reporttype) is `file` or `s3`.

## `reportPath`

`reportPath` describes the location where the report is written to.

If [`reportType`](#reporttype) is set to `file`, then set `reportPath` to a filepath.
For example: `/foo/bar.json`.

If the value `s3` is used in [`reportType`](#reporttype), then use a S3 URI.
For example: `s3://bucket-name/key-name`.

## `reportType`

Defines how the report is exposed:

- `<unset>` If unset, no report will be provided, though the debug logs will still have partial information of the report
- `logging` The report will be printed as part of the log messages on `INFO` level
- `file` The report will be written to a path provided by [`reportPath`](#reportpath)
- `s3` The report is pushed to an S3 bucket defined by [`reportPath`](#reportpath). This option reuses [`s3Endpoint`](#s3endpoint) and [`s3PathStyle`](#s3pathstyle)

## `repositories`

The `repositories` array can contain a mix of repository names, and objects which can override Global and Repo configuration for a specified repository.

For instance:

```js
module.exports = {
  repositories: [
    // we trust this repository's authors to run `make generate` in some cases
    {
      repository: 'g/r1',
      allowedCommands: ['^make generate$'],
    },
    // this repository doesn't get any specific configuration
    'g/r2',
  ],
};
```

## `repositoryCache`

Set this to `"enabled"` to have Renovate maintain a JSON file cache per-repository to speed up extractions.
Set to `"reset"` if you ever need to bypass the cache and have it overwritten.
JSON files will be stored inside the `cacheDir` beside the existing file-based package cache.

## `repositoryCacheForceLocal`

If set to `true`, Renovate will persist repository cache locally after uploading to S3.

This is useful if you want to keep a local copy of the cache for debugging purposes or for faster access to the cache.

## `repositoryCacheType`

```ts title="Set repositoryCacheType to an S3 URI to enable S3 backed repository cache"
{
  repositoryCacheType: 's3://bucket-name';
}
```

Renovate uses the [AWS SDK for JavaScript V3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/welcome.html) to connect to the S3 instance.
Therefore, Renovate supports all the authentication methods supported by the AWS SDK.
Read more about [the default credential provider chain for AWS SDK for JavaScript V3](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-credential-providers/#fromnodeproviderchain).

!!! tip
  If you are storing the repository cache on Amazon S3 then you may set a folder hierarchy as part of `repositoryCacheType`.
  For example, `repositoryCacheType: 's3://bucket-name/dir1/.../dirN/'`.

!!! note
  S3 repository is used as a repository cache (e.g. extracted dependencies) and not a lookup cache (e.g. available versions of dependencies). To keep the latter remotely, define [Redis URL](#redisurl).

## `requireConfig`

By default, Renovate needs a Renovate config file in each repository where it runs before it will propose any dependency updates.

You can choose any of these settings:

- `"required"` (default): a repository config file must be present
- `"optional"`: if a config file exists, Renovate will use it when it runs
- `"ignored"`: config files in the repo will be ignored, and have no effect

This feature is closely related to the `onboarding` config option.
The combinations of `requireConfig` and `onboarding` are:

|                          | `onboarding=true`                                                                                                                                        | `onboarding=false`                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `requireConfig=required` | An onboarding PR will be created if no config file exists. If the onboarding PR is closed and there is no config file, then the repository is skipped.   | Repository is skipped unless a config file is added manually. |
| `requireConfig=optional` | An onboarding PR will be created if no config file exists. If the onboarding PR is closed and there is no config file, the repository will be processed. | Repository is processed regardless of config file presence.   |
| `requireConfig=ignored`  | No onboarding PR will be created and repo will be processed while ignoring any config file present.                                                      | Repository is processed, any config file is ignored.          |

## `s3Endpoint`

If set, Renovate will use this string as the `endpoint` when creating the AWS S3 client instance.

## `s3PathStyle`

If set, Renovate will enable `forcePathStyle` when creating the AWS S3 client instance.

For example:

| `s3PathStyle` | Path                               |
| ------------- | ---------------------------------- |
| `off`         | `https://bucket.s3.amazonaws.com/` |
| `on`          | `https://s3.amazonaws.com/bucket/` |

Read the [AWS S3 docs, Interface BucketEndpointInputConfig](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/clients/client-s3/interfaces/bucketendpointinputconfig.html) to learn more about path-style URLs.

## `secrets`

Secrets may be configured by an administrator in `config.js`, which will then make them available for templating within repository configs.
For example, to configure a `GOOGLE_TOKEN` to be accessible by all repositories:

```js
module.exports = {
  secrets: {
    GOOGLE_TOKEN: 'abc123',
  },
};
```

They can also be configured per repository, e.g.

```js
module.exports = {
  repositories: [
    {
      repository: 'abc/def',
      secrets: {
        GOOGLE_TOKEN: 'abc123',
      },
    },
  ],
};
```

It could then be used in a repository config or preset like so:

```json
{
  "hostRules": [
    {
      "matchHost": "google.com",
      "token": "{{ secrets.GOOGLE_TOKEN }}"
    }
  ]
}
```

Secret names must start with an upper or lower case character and can have only characters, digits, or underscores.

## `token`

## `unicodeEmoji`

If enabled emoji shortcodes are replaced with their Unicode equivalents.
For example: `:warning:` will be replaced with `⚠️`.

## `urlReplacements`

You can use `urlReplacements` to make Renovate fetch from a mirror, without any user configuration changes.

For example, if your organization sends all traffic through `https://artifactory.example.com`, you can make Renovate fetch from Maven Central through it:

```json {configType=global}
{
  "urlReplacements": [
    {
      "matchUrlPrefix": "https://repo.maven.apache.org/maven2/",
      "replaceUrlPrefix": "https://artifactory.example.com/maven-public/"
    },
    {
      "matchUrlPrefix": "https://repo1.maven.org/maven2/",
      "replaceUrlPrefix": "https://artifactory.example.com/maven-public/"
    }
  ]
}
```

Maven Central is available at both URLs, so each needs its own rule.

!!! note
  `urlReplacements` currently only supports the `maven` datasource, and lookups using the `maven` host type.
  Requests of all other datasources, including `clojure`, `sbt-package` and `sbt-plugin`, keep their original URL.

When applying `urlReplacements`, Renovate will:

1. Replace the `matchUrlPrefix` at the start of a request URL with the `replaceUrlPrefix`
1. Ignore rules whose prefixes do not meet the [`matchUrlPrefix`](#urlreplacementsmatchurlprefix) requirements, and log a warning for them
1. Not chain rules, so a rewritten URL is never rewritten again
   - The `replaceUrlPrefix` of a rule must not overlap any `matchUrlPrefix`, including the `matchUrlPrefix` of the same rule
   - Two prefixes overlap when one starts with the other
   - Renovate ignores such rules and logs a warning
   - Config validation reports them as errors
1. Apply the first matching rule, in the order of the `urlReplacements` array in your config
   - Renovate does not sort the rules
   - A rule whose `matchUrlPrefix` starts with the `matchUrlPrefix` of an earlier rule never applies, so put longer prefixes first
   - Renovate ignores such rules and logs a warning
   - Config validation warns about them

`urlReplacements` applies to all repositories, and cannot be set in a [`repositories`](#repositories) object entry.

The rewrite only applies to the HTTP requests Renovate makes itself, not to package manager commands.
Renovate only rewrites `GET` and `HEAD` requests, and keeps the original URL for all other methods.

Registry URLs and lookup results keep the original URL.
Cached HTTP responses are stored under the mirror URL, so responses of the mirror and of the original host are never mixed up.
Lookup results and not-found responses are cached separately for a mirror too, so Renovate instances with and without a mirror rule can share a package cache.

Renovate applies only the host rules that match the mirror URL to a rewritten request.
Host rules for the original URL do not apply to it, including credentials, `abortOnError`, `abortIgnoreStatusCodes`, timeouts and concurrency limits.
Add a host rule for the mirror with the options you need, such as `timeout` or `concurrentRequestLimit`.
Any host rule which matches the mirror URL applies, including rules with a broad `matchHost` domain and host rules from repository config.
[`internalHostAccess`](#internalhostaccess) is also resolved for the mirror URL only.

If the mirror is on an internal host, add a host rule to your global config which grants access to it with [`hostRules.allowInternal`](#hostrulesallowinternal), see also [`internalHostAccess`](#internalhostaccess):

```json {configType=global}
{
  "hostRules": [
    {
      "hostType": "maven",
      "matchHost": "https://artifactory.example.com/maven-public/",
      "allowInternal": true
    }
  ]
}
```

This rule permits only `maven` requests to URLs below that path.
The rule must not carry credentials or headers, or Renovate skips the mirror.
A rule which names only the host, like `artifactory.example.com`, permits every host type and every path on that host.

### Mirror authentication

The mirror must allow anonymous access, as Renovate does not support mirrors with credentials yet.
Support for mirrors with credentials is tracked in [#48700](https://github.com/renovatebot/renovate/issues/48700).

Renovate does not rewrite a request when:

- the request itself has credentials
- the host rule for the original URL has a `token`, a `password`, a client certificate or key, a certificate authority, or any `headers`
- the host rule for the original URL has `enabled=false`
- the host rule for the mirror URL has a `token`, a `password`, a client certificate or key, or any `headers`

Renovate sends such requests to the original host, or rejects them when the original host is disabled, and logs this at debug level.
So any host rule with credentials which matches the original URL or the mirror URL keeps the mirror from being used.
Scope your credential host rules with `matchHost`.

A host rule for the mirror URL with `enabled=false` does not keep the mirror from being used.
Renovate rejects such rewritten requests, and does not fall back to the original host.

!!! warning
  `urlReplacements` is not a security or egress control.
  Requests of other datasources, requests with credentials, URLs which do not match a `matchUrlPrefix`, and redirects to other hosts still go to the original or redirected host.
  Repository config can also keep a request off the mirror, for example with a host rule with credentials for the original host, or with a registry URL which is spelled differently from the `matchUrlPrefix`.
  If every request must go through the mirror, enforce this with egress rules on your network.

### `urlReplacements.matchUrlPrefix`

The URL prefix to replace, for example `https://repo.example.com/`.
It must be an absolute `http://` or `https://` URL which:

- ends with `/`, so the replacement cannot change the host
- is already normalized, for example a lowercase host, no default port, and no `..` segments
- has no username, password, query or fragment

It can use [`secrets`](#secrets) and [`variables`](#variables), like `{{ variables.MAVEN_MIRROR }}`.
Config validation skips such values, and Renovate ignores the rule with a warning when the applied value does not meet these requirements.

### `urlReplacements.replaceUrlPrefix`

The URL prefix to use instead of `matchUrlPrefix`.
It has the same requirements as `matchUrlPrefix`, and one more:

- it must not be an `http://` URL when `matchUrlPrefix` is an `https://` URL, so a rule cannot downgrade the connection

Renovate ignores such a rule and logs a warning, and config validation reports an error.

### Maven datasource specifics

Renovate does not rewrite requests to `s3://` Maven registries, as it uses the AWS SDK for them.
Renovate never rewrites requests to `artifactregistry:` Maven registries.

A credential host rule without `matchHost`, for example one with only a `hostType` of `maven`, matches the original URL, so it keeps the mirror from being used.

The `maven` datasource treats temporary errors of a Maven Central mirror, like rate limiting (HTTP 429) or server errors (HTTP 5xx), like those of Maven Central itself: it logs them as Maven Central errors and fails the lookup of that dependency.
Renovate adds a lookup warning for the dependency and still updates the other dependencies of the repository, but in that run it leaves group branches unchanged and does not prune stale branches.
Do not set `abortOnError` for a Maven mirror: the `maven` datasource turns the resulting errors into lookups without results, so Renovate can prune branches of updates it then no longer finds.

The `maven` datasource caches not-found responses (HTTP 404) of a mirror for 15 minutes, while it caches those of the original host for 12 to 24 hours.
A [`cacheTtlOverride`](#cachettloverride) which matches the `datasource-maven:metadata-not-found` or `datasource-maven:postprocess-reject` namespace replaces these times, for a mirror too.
Proxies like Nexus or Artifactory also return HTTP 404 when their upstream is unavailable or rate limited, and keep that result in their own negative cache.
Keep this cache of the mirror short too, for example "Not found cache TTL" in Nexus or "Missed Retrieval Cache Period" in Artifactory.

A mirror caches metadata such as `maven-metadata.xml`, so new releases can show up later than on the original registry.
Set the metadata cache time of the mirror to the delay you accept, for example "Maximum metadata age" in Nexus (24 hours by default) or "Metadata Retrieval Cache Period" in Artifactory.

Maven release timestamps come from the `Last-Modified` header of the mirror, which depends on the upstream of the mirror.
A proxy of `repo.maven.apache.org` keeps the dates of Maven Central, while a proxy of a re-hosted copy, like the Maven Central mirror of Google, reports the upload time of that copy, which is later.
Timestamps can only be later than the real release, so [`minimumReleaseAge`](./configuration-options.md#minimumreleaseage) waits longer, never shorter.
If the mirror sends no `Last-Modified` header, the releases have no timestamp.
With a `minimumReleaseAge`, their updates then stay pending with the default [`minimumReleaseAgeBehaviour`](./configuration-options.md#minimumreleaseagebehaviour) `timestamp-required`, and skip the age check with `timestamp-optional`.

## `useCloudMetadataServices`

Some cloud providers offer services to receive metadata about the current instance, for example [AWS Instance metadata](https://docs.aws.amazon.com/AWSEC2/latest/WindowsGuide/ec2-instance-metadata.html) or [GCP VM metadata](https://cloud.google.com/compute/docs/metadata/overview).
You can control if Renovate should try to access these services with the `useCloudMetadataServices` config option.

!!! note
  This should only be set via an environment variable, as it is used before Renovate initializes its global configuration.

## `userAgent`

Specifies the `user-agent` header sent with HTTP requests.
Supports `{{renovateVersion}}` as a template variable for the current Renovate version.

## `username`

The only time where `username` is required is if using `username` + `password` credentials for the `bitbucket` platform.
You do not need to configure `username` directly if you have already configured `token`.
Renovate will use the token to discover its username on the platform, including if you are running Renovate as a GitHub App.

## `variables`

Variables may be configured by an administrator in `config.js`, which will then make them available for templating within repository configs.
This config option behaves exactly like [secrets](#secrets), except that it will not be masked in the logs.
For example, to configure a `SOME_VARIABLE` to be accessible by all repositories:

```js
module.exports = {
  variables: {
    SOME_VARIABLE: 'abc123',
  },
};
```

They can also be configured per repository, e.g.

```js
module.exports = {
  repositories: [
    {
      repository: 'abc/def',
      variables: {
        SOME_VARIABLE: 'abc123',
      },
    },
  ],
};
```

It could then be used in a repository config or preset like so:

```json
{
  "packageRules": [
    {
      "matchUpdateTypes": ["patch"],
      "addLabels": ["{{ variables.SOME_VARIABLE }}"]
    }
  ]
}
```

## `writeDiscoveredRepos`

By default, Renovate processes each repository that it finds.
You can use this optional parameter so Renovate writes the discovered repositories to a JSON file and exits.

Known use cases consist, among other things, of horizontal scaling setups.
See [Scaling Renovate on self-hosted GitLab](https://github.com/renovatebot/renovate/discussions/13172).

Usage: `renovate --write-discovered-repos=/tmp/renovate-repos.json`

<!-- schema-validation-disable-next-block -->

```json
["myOrg/myRepo", "myOrg/anotherRepo"]
```
