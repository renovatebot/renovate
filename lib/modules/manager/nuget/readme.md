Use [`packageRules`](../../../configuration-options.md#packagerules) to control the behavior of the NuGet package manager.

The NuGet package manager supports these SDK-style files and formats:

- `.csproj`
- `.fsproj`
- `.sqlproj` (SSDT SQL projects)
- `.vbproj`
- `.props`
- `.targets`
- `global.json`
- `dotnet-tools.json`

MSBuild SDK dependencies are also extracted from:

- `<Sdk Name="..." Version="..." />` elements
- `<Import ... Sdk="..." Version="..." />` elements
- `<Project Sdk="name/version">` attributes
- `global.json` → `msbuild-sdks`

.NET Core projects are supported by default.

For Renovate to work with .NET Framework projects, you need to update these files so they match the new SDK-style format:

- `.csproj`
- `.fsproj`
- `.vbproj`
- `.props`
- `.targets`

You can also extract from the single code file projects (since `.NET 10`).
But, you need to add those files manually to the `managerFilePatterns` as they are not supported by default.

### Disabling updates for pinned versions

In NuGet, when you use versions like `Version="1.2.3"` then it means "1.2.3 or greater" (an open-ended minimum, with no upper bound).
When you use versions like `Version="[1.2.3]"` then it means "exactly 1.2.3".

If you would like Renovate to disable updating of exact versions (warning: you might end up years out of date and not realize it) then here is an example configuration to achieve that:

```json
{
  "packageRules": [
    {
      "description": "Skip pinned versions",
      "matchManagers": ["nuget"],
      "matchCurrentValue": "/^\\[[^,]+\\]$/",
      "enabled": false
    }
  ]
}
```

### Getting updates for non-pinned (bare) versions

Per [NuGet's versioning rules](https://learn.microsoft.com/en-us/nuget/concepts/package-versioning?tabs=semver20sort#version-ranges), a bare version such as `Version="1.2.3"` is an _open-ended minimum_ (`1.2.3` or greater) — so it is NuGet, not Renovate, that treats this as a range rather than a single version.
The default `rangeStrategy` of `auto` resolves to `replace` for NuGet, and `replace` cannot produce an update for an open-ended minimum: every newer release already satisfies "1.2.3 or greater", so there is nothing to replace.
The result is that Renovate detects no updates for these dependencies and closes any existing update PRs.

To keep receiving updates for bare versions, set `rangeStrategy` to `bump`.
With `bump`, Renovate raises the minimum to the newest release (for example `1.2.3` to `1.5.0`):

```json
{
  "packageRules": [
    {
      "description": "Bump bare NuGet versions to the latest release",
      "matchManagers": ["nuget"],
      "rangeStrategy": "bump"
    }
  ]
}
```

!!! note
  This is a change in behavior.
  Earlier versions of Renovate anchored the "current version" directly to the value in your project file, so bare versions received updates under any `rangeStrategy`.
  Since Renovate `43.208.2`, Renovate no longer treats a range (including a bare NuGet version) as the current version, so the `rangeStrategy` now decides the outcome: use `bump` to restore the previous update behavior.

### Filtering updates by target framework

Renovate can skip releases which do not support the .NET version your project targets.
For example, a `net10.0` project would otherwise get an update to `Microsoft.AspNetCore.OpenApi` `11.0.0`, which only supports `net11.0`.

Renovate extracts the lowest .NET version that a file targets as the `%targetFramework` constraint, such as `10.0` for `net10.0`.
It reads the `TargetFramework` or `TargetFrameworks` property from:

1. The file itself, if it sets the property
1. For a project file: the nearest `Directory.Build.props` file in the same folder or a parent folder
1. For a `Directory.Packages.props`, `Packages.props` or `Directory.Build.props` file, such as with [Central Package Management](https://learn.microsoft.com/nuget/consume-packages/central-package-management): all projects in the same folder or below, each using their own target framework or that of their nearest `Directory.Build.props` file

The NuGet datasource reads which target frameworks each release supports from the `dependencyGroups` of NuGet v3 feeds.

This filtering is off by default, set [`constraintsFiltering`](../../../configuration-options.md#constraintsfiltering) to `strict` to enable it:

```json
{
  "packageRules": [
    {
      "matchManagers": ["nuget"],
      "constraintsFiltering": "strict"
    }
  ]
}
```

Renovate only filters releases when it can tell for sure:

- Every target framework must be .NET 5 or later, or .NET Core, so if any project targets .NET Framework or .NET Standard, the file is not filtered
- Every project must have a target framework that Renovate can find, so target frameworks set with a variable, or in files other than those listed above, are not detected
- A release is only filtered out if every target framework it supports is a newer .NET version than the one your project targets
- The feed must include `dependencyGroups` in its registration responses, otherwise nothing is filtered for packages from that feed

If Renovate cannot detect the target framework, you can set it with the [`constraints`](../../../configuration-options.md#constraints) config option:

```json
{
  "constraints": {
    "%targetFramework": "10.0"
  },
  "constraintsVersioning": {
    "%targetFramework": "nuget"
  }
}
```

### Workload restore

Sometimes you need to run `dotnet workload restore` to ensure that all required workloads are installed before restoring the project.
You can enable this behavior by adding `dotnetWorkloadRestore` to the `postUpdateOptions` in your Renovate configuration.

```json
{
  "postUpdateOptions": ["dotnetWorkloadRestore"]
}
```
