With `customManagers` using `regex` you can configure Renovate so it finds dependencies that are not detected by its other built-in package managers.

Renovate supports the `ECMAScript (JavaScript)` flavor of regex.

Renovate uses the `uhop/node-re2` package that provides bindings for [`google/re2`](https://github.com/google/re2).
Read about [`uhop/node-re2`'s limitations in their readme](https://github.com/uhop/node-re2#limitations-things-re2-does-not-support).
The `regex` manager is unique in Renovate because:

- It is configurable via regex named capture groups
- It can extract any `datasource`
- By using the `customManagers` config, you can create multiple "regex managers" for the same repository

We have [additional Handlebars helpers](../../../templates.md#additional-handlebars-helpers) to help you perform common transformations on the regex manager's template fields.
Also read the documentation for the [`customManagers` config option](../../../configuration-options.md#custommanagers).

If you have limited managers to run within [`enabledManagers` config option](../../../configuration-options.md#enabledmanagers), you need to add `"custom.regex"` to the list.

### Targeting a custom manager from `packageRules`

Custom managers are named `custom.<customType>` in `packageRules`, so a regex manager is matched with `"custom.regex"`:

```json
{
  "packageRules": [
    {
      "matchManagers": ["custom.regex"],
      "matchDatasources": ["nuget"],
      "rangeStrategy": "bump"
    }
  ]
}
```

Config validation rejects `"regex"`, because it is not a manager name.

!!! note
  A regex manager does not inherit the default config of the manager that normally handles the file type, it uses its own defaults instead.
  <br>
  For example, the `nuget` manager defaults `rangeStrategy` to `bump` so that bare NuGet versions keep getting updates, but a regex manager that extracts NuGet dependencies uses the `auto` default instead.
  Read [Getting updates for non-pinned (bare) versions](../nuget/index.md#getting-updates-for-non-pinned-bare-versions) to learn when you need to set `rangeStrategy` yourself.

### Required Fields

The first two required fields are `managerFilePatterns` and `matchStrings`:

- `managerFilePatterns` works the same as any manager
- `matchStrings` is a `regex` custom manager concept and is used for configuring a regular expression with named capture groups

#### Information that Renovate needs about the dependency

Before Renovate can look up a dependency and decide about updates, it must have this info about each dependency:

| Info type                                            | Required | Notes                                                     | Docs                                                                           |
| :--------------------------------------------------- | :------- | :-------------------------------------------------------- | :----------------------------------------------------------------------------- |
| Name of the dependency                               | Yes      |                                                           |                                                                                |
| `datasource`                                         | Yes      | Example datasources: npm, Docker, GitHub tags, and so on. | [Supported datasources](../../datasource/index.md#supported-datasources)       |
| Version scheme to use. Defaults to `semver-coerced`. | Yes      | You may set another version scheme, like `pep440`.        | [Supported versioning schemes](../../versioning/index.md#supported-versioning) |

### Required capture groups

You must:

- Capture the `currentValue` or `currentDigest` of the dependency in a named capture group
- Set a `depName` or `packageName` capture group. Or use a template field: `depNameTemplate` and `packageNameTemplate`
- Set a `datasource` capture group, or a `datasourceTemplate` config field

### Optional capture groups

You may use any of these items:

- A `depType` capture group, or a `depTypeTemplate` config field
- A `versioning` capture group, or a `versioningTemplate` config field. If neither are present, Renovate defaults to `semver-coerced`
- An `extractVersion` capture group, or an `extractVersionTemplate` config field
- A `registryUrl` capture group, or a `registryUrlTemplate` config field. If it is a valid URL, it will be converted to the `registryUrls` field as a single-length array
- An `indentation` capture group. It must be either empty, or whitespace only (otherwise `indentation` will be reset to an empty string)

### Digest pinning

Renovate only pins a digest (for example with `docker:pinDigests`) when it can write it into the file.
It updates a captured `currentDigest` in place.
If you capture a `currentDigest` and use an `autoReplaceStringTemplate`, the template must write `newDigest`, else every digest or version update of a dependency with a digest fails, because the template would drop the digest.
To pin a dependency without a digest, you need both:

- An optional `currentDigest` capture group in the same match string as `currentValue`, for example `(?:@(?<currentDigest>sha256:[a-f0-9]+))?`. The `currentValue` capture group must not match the `@` and the digest
- An [`autoReplaceStringTemplate`](../../../configuration-options.md#custommanagersautoreplacestringtemplate) that writes `newDigest`. The template replaces the whole matched string, for example `image: {{{depName}}}:{{{newValue}}}{{#if newDigest}}@{{{newDigest}}}{{/if}}`

Otherwise Renovate never adds a digest to dependencies without a digest, not on version updates either.
If your match string matches a digest without capturing it, Renovate cannot update that digest.
A version update keeps the old digest, or drops it when you use an `autoReplaceStringTemplate`.

### Regular Expression Capture Groups

To be effective with the regex manager, you should understand regular expressions and named capture groups.
But enough examples may compensate for lack of experience.

```Dockerfile title="Example Dockerfile"
FROM node:12
ENV YARN_VERSION=1.19.1
RUN curl -o- -L https://yarnpkg.com/install.sh | bash -s -- --version ${YARN_VERSION}
```

You would need to capture the `currentValue` with a named capture group, like this: `ENV YARN_VERSION=(?<currentValue>.*?)\\n`.

To update a version string multiple times in a line: use multiple `matchStrings`, one for each occurrence.

```json5 title="Full Renovate .json5 config"
{
  customManagers: [
    {
      customType: 'regex',
      managerFilePatterns: ['file-you-want-to-match'],
      matchStrings: [
        // for the version on the left part, ignoring the right
        '# renovate: datasource=(?<datasource>.*?) depName=(?<depName>.*?)( versioning=(?<versioning>.*?))?\\s\\S+?:(?<currentValue>\\S+)\\s+\\S+:.+',
        // for the version on the right part, ignoring the left
        '# renovate: datasource=(?<datasource>.*?) depName=(?<depName>.*?)( versioning=(?<versioning>.*?))?\\s\\S+?:\\S+\\s+\\S+:(?<currentValue>\\S+)',
      ],
      versioningTemplate: '{{#if versioning}}{{{versioning}}}{{else}}semver{{/if}}',
    },
  ],
}
```

```text title="Example of how the file-you-want-to-match could look like"
# renovate: datasource=github-tags depName=org/repo versioning=loose
something:4.7.2    something-else:4.7.2
```

#### Online regex testing tool tips

If you are looking for an online regex testing tool that supports capture groups, try [regex101.com](<https://regex101.com/?flavor=javascript&flags=g&regex=ENV%20YARN_VERSION%3D(%3F%3CcurrentValue%3E.*%3F)%5Cn&testString=FROM%20node%3A12%0AENV%20YARN_VERSION%3D1.19.1%0ARUN%20curl%20-o-%20-L%20https%3A%2F%2Fyarnpkg.com%2Finstall.sh%20%7C%20bash%20-s%20--%20--version%20%24%7BYARN_VERSION%7D>).
You must select the `ECMAScript (JavaScript)` flavor of regex.
Backslashes (`'\'`) of the resulting regex have to still be escaped e.g. `\n\s` → `\\n\\s`.
You can use the Code Generator in the sidebar and copy the regex in the generated "Alternative syntax" comment into JSON.

##### Renovate's regex differs from the online tools

The `regex` manager uses [RE2](https://github.com/google/re2/wiki/WhyRE2) which **does not support** [backreferences and lookahead assertions](https://github.com/uhop/node-re2#limitations-things-re2-does-not-support).

The `regex` manager matches are done _per-file_, not per-line!
This means the `^` and `$` regex assertions only match the beginning and end of the entire _file_.
If you need to match line boundaries you can use `(?:^|\r\n|\r|\n|$)`.

### Configuration templates

In many cases, named capture groups alone are not enough and you will need to give Renovate more information so it can look up a dependency.
Continuing the above example with Yarn, here is the full Renovate config:

```json
{
  "customManagers": [
    {
      "customType": "regex",
      "managerFilePatterns": ["/^Dockerfile$/"],
      "matchStrings": ["ENV YARN_VERSION=(?<currentValue>.*?)\\n"],
      "depNameTemplate": "yarn",
      "datasourceTemplate": "npm"
    }
  ]
}
```

### Advanced Capture

Say your `Dockerfile` has many `ENV` variables that you want to keep up-to-date.
But you do not want to write a regex custom manager rule for _each_ variable.
Instead you enhance your `Dockerfile` like this:

```Dockerfile
# renovate: datasource=github-tags depName=node packageName=nodejs/node versioning=node
ENV NODE_VERSION=20.10.0
# renovate: datasource=github-releases depName=composer packageName=composer/composer
ENV COMPOSER_VERSION=1.9.3
# renovate: datasource=docker packageName=docker versioning=docker
ENV DOCKER_VERSION=19.03.1
# renovate: datasource=npm packageName=yarn
ENV YARN_VERSION=1.19.1
```

This `Dockerfile` is meant as an example, your `Dockerfile` may be a lot bigger.

You could configure Renovate to update the `Dockerfile` like this:

```json
{
  "customManagers": [
    {
      "customType": "regex",
      "description": "Update _VERSION variables in Dockerfiles",
      "managerFilePatterns": [
        "/(^|/|\\.)Dockerfile$/",
        "/(^|/)Dockerfile\\.[^/]*$/"
      ],
      "matchStrings": [
        "# renovate: datasource=(?<datasource>[a-z-]+?)(?: depName=(?<depName>.+?))? packageName=(?<packageName>.+?)(?: versioning=(?<versioning>[a-z-]+?))?\\s(?:ENV|ARG) .+?_VERSION=(?<currentValue>.+?)\\s"
      ]
    }
  ]
}
```

We could drop the `versioningTemplate` because Renovate defaults to `semver-coerced` versioning.
But we included the `versioningTemplate` config option to show you why we call these fields _templates_: because they are compiled using Handlebars and so can be composed from values you collect in named capture groups.

You should use triple brace `{{{ }}}` templates like `{{{versioning}}}` to be safe.
This is because Handlebars escapes special characters with double braces (by default).

By adding `renovate: datasource=` and `depName=` comments to the `Dockerfile` you only need _one_ `customManager` instead of _four_.
The `Dockerfile` is documented better as well.

The syntax in the example is arbitrary, and you can set your own syntax.
If you do, update your `matchStrings` regex!

For example the `appVersion` property in a `Chart.yaml` of a Helm chart is always referenced to an Docker image.
In such scenarios, some values can be hard-coded.
For example:

```yaml
apiVersion: v2
name: amazon-eks-pod-identity-webhook
description: A Kubernetes webhook for pods that need AWS IAM access
version: 1.0.3
type: application
# renovate: image=amazon/amazon-eks-pod-identity-webhook
appVersion: 'v0.4.0'
```

Using the `customManagers` below, Renovate looks for available Docker tags of the image `amazon/amazon-eks-pod-identity-webhook`.

```json
{
  "customManagers": [
    {
      "customType": "regex",
      "datasourceTemplate": "docker",
      "managerFilePatterns": ["/(^|/)Chart\\.yaml$/"],
      "matchStrings": [
        "#\\s?renovate: image=(?<depName>.*?)\\s?appVersion:\\s?\\'?(?<currentValue>[\\w+\\.\\-]*)'"
      ]
    }
  ]
}
```

### Using customManager to update the dependency name in addition to version

#### Updating `gitlab-ci include` dep names

You can use the regex manager to update the `depName` and the version.
This can be handy when the location of files referenced in gitlab-ci `includes:` fields has changed.

You may need to set a second `matchString` for the new name to ensure the regex manager can detect the new value.
For example:

```json
{
  "customManagers": [
    {
      "customType": "regex",
      "managerFilePatterns": ["/.*y[a]?ml$/"],
      "matchStringsStrategy": "combination",
      "matchStrings": [
        "['\"]?(?<depName>/pipeline-fragments/fragment-version-check)['\"]?\\s*ref:\\s['\"]?(?<currentValue>[\\d-]*)['\"]?",
        "['\"]?(?<depName>pipeline-solutions/gitlab/fragments/fragment-version-check)['\"]?\\s*ref:\\s['\"]?(?<currentValue>[\\d-]*)['\"]?"
      ],
      "depNameTemplate": "pipeline-solutions/gitlab/fragments/fragment-version-check",
      "autoReplaceStringTemplate": "'{{{depName}}}'\n    ref: {{{newValue}}}",
      "datasourceTemplate": "gitlab-tags",
      "versioningTemplate": "gitlab-tags"
    }
  ]
}
```

The config above will migrate:

```yaml
- project: 'pipeline-fragments/docker-lint'
  ref: 2-4-0
  file: 'ci-include-docker-lint-base.yml'
```

To this:

```yaml
- project: 'pipeline-solutions/gitlab/fragments/docker-lint'
  ref: 2-4-1
  file: 'ci-include-docker-lint-base.yml'
```

#### Handling scenarios where dependency name must be extracted from the file path

Some repositories structure dependencies so that the dependency name is embedded in the file path itself.
Two common patterns are:

```bash
packages/
  <package-name>/

# or

packages/
  <package-name-1>/
    version.txt
  <package-name-2>/
    version.txt
```

In these situations, the regex manager may need to derive the dependency name from either the filename or the directory containing that file.

Renovate exposes two template fields that help with this:

1. `packageFile`: Filename of the matched file
1. `packageFileDir`: Directory path where the file exists (relative to repo root)

For example, if you package file exists at `home/packages/package.json`, then:

`packageFile` will be `package.json`
`packageFileDir` will be `home/packages`

These values can be referenced inside `depNameTemplate` or `packageNameTemplate`.

!!! note
  Only the regex manager's `*Template` fields get the bare filename in `packageFile`.
  In all other templates, like `branchName`, `commitMessage` or `packageRules`, `packageFile` is the full path relative to the repository root.

If your dependency folder looks like:

```bash
packages/my-lib/version.txt
```

You can configure the regex manager like:

```json
{
  "customManagers": [
    {
      "customType": "regex",
      "managerFilePatterns": ["packages/.*/version\\.txt$"],
      "matchStrings": ["(?<currentValue>.+)"],
      "depNameTemplate": "{{lookup (split packageFileDir '/') 1 }}",
      "datasourceTemplate": "github-tags"
    }
  ]
}
```

`lookup (split packageFileDir '/') 1` takes the second path segment (`my-lib`).
Change the index if your package directories are nested deeper.
