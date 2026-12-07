Extracts the `[compat]` entries of Julia `Project.toml` and `JuliaProject.toml` files.
Each entry is looked up with the [`julia`](../../datasource/julia/index.md) datasource and [`julia`](../../versioning/julia/index.md) versioning, in the General registry by default.
To match these dependencies by datasource in `packageRules`, use `julia`, also for packages in General: `"matchDatasources": ["julia"]`.

To look packages up in other registries too, list them in `registryUrls`: General by name, as in Pkg, and the others by git URL.
The others are cloned, which the Renovate admin must allow with [`allowCustomJuliaRegistries`](../../../self-hosted-configuration.md#allowcustomjuliaregistries).
The registries are tried in the listed order:

```json
{
  "julia": {
    "registryUrls": ["General", "https://github.com/HolyLab/HolyLabRegistry"]
  }
}
```

With `packageRules`, some packages or some project files can have other registries:

```json
{
  "packageRules": [
    {
      "matchManagers": ["julia"],
      "matchDepNames": ["CachedCalls"],
      "registryUrls": ["https://github.com/HolyLab/HolyLabRegistry"]
    },
    {
      "matchManagers": ["julia"],
      "matchFileNames": ["tools/**"],
      "registryUrls": ["General"]
    }
  ]
}
```

The manager skips:

- the `julia` entry, which constrains the Julia version itself. Raising its lower bound drops support for older Julia versions, which is the maintainer's decision.
- the standard libraries that ship only with Julia, such as `LinearAlgebra` and `Test`, because General has no versions for them. The list is fixed: if one of them is added to General later, the manager keeps skipping it until the list is updated.
- a package that `[sources]` takes from a git repository or a local path.

A package's UUID comes from `[deps]`, `[weakdeps]` or `[extras]`, and only the package with that name and UUID matches.
A package from a registry that is not listed then gets no updates, even if General has a package of that name.
Its lookup fails on every run, as does the lookup of a package that no listed registry has.
List their registry in `registryUrls`, or skip them by disabling them with `packageRules`:

```json
{
  "packageRules": [
    {
      "matchManagers": ["julia"],
      "matchDepNames": ["MyPrivatePackage"],
      "enabled": false
    }
  ]
}
```

A package's `depType` is the section that lists it, `deps`, `weakdeps` or `extras`, or for a package in `[extras]`, the target that `[targets]` lists it for, `test` or `build`.
So `matchDepTypes` targets the test dependencies in `[targets]`, and `matchFileNames` those in a `test/Project.toml`, which are `deps` of that file.
For example, to group the updates of test dependencies:

```json
{
  "packageRules": [
    {
      "matchManagers": ["julia"],
      "matchDepTypes": ["test"],
      "groupName": "test dependencies"
    },
    {
      "matchManagers": ["julia"],
      "matchFileNames": ["**/test/Project.toml"],
      "groupName": "test dependencies"
    }
  ]
}
```

The default `rangeStrategy` is `widen`, which adds a specifier for the new release, as CompatHelper does: `"0.10, 0.11"` with 0.12.1 becomes `"0.10, 0.11, 0.12"`, and `"0.12"` with 1.9.24 becomes `"0.12, 1"`.

The manager updates the project's manifests with Pkg, as Pkg picks them: those of the workspace that lists the project in its `[workspace]` `projects`, as in Julia 1.12 and later, or else the file that the project's `manifest` entry names, or else each `JuliaManifest-vX.Y.toml` or `Manifest-vX.Y.toml`, and `JuliaManifest.toml` or `Manifest.toml`.
With [`bumpVersion`](../../../configuration-options.md#bumpversion), it also increments the project's `version`.
An update sets the manifest to the versions that Renovate updates to, and `lockFileMaintenance` updates all the manifest's packages.
Pkg runs in the Julia that wrote the manifest: exactly its `julia_version`, or the latest 1.6 for a manifest without `julia_version`, which Julia 1.6 or older wrote.
With `binarySource=install` or `docker`, a `constraints.julia`, in Julia's compat syntax such as `"~1.10.12"`, must still resolve to that version, as Pkg refuses to run in another.
With `binarySource=global`, `julia` on the `PATH` must be that version, or [juliaup](https://github.com/JuliaLang/juliaup) 1.12 or later installed, which runs it as `julia +<version>`.
juliaup needs the channel of that exact version, such as `1.10.12`, even if a `1.10` channel has it: add it with `juliaup add 1.10.12`, or set `juliaup config autoinstallchannels true` to let juliaup add it, or install it first.
`JULIAUP_DEPOT_PATH`, `JULIAUP_SERVER` and `JULIAUP_NIGHTLY_SERVER` are passed on to juliaup.
A manifest written by a nightly build, with a `julia_version` such as `1.14.0-DEV`, fails to update with every `binarySource`, as no Julia release or juliaup channel matches it.

Pkg finds the packages in General and, with [`allowCustomJuliaRegistries`](../../../self-hosted-configuration.md#allowcustomjuliaregistries), in the other registries of `registryUrls`: those of the updated packages, or for `lockFileMaintenance` those of its branch.
Pkg needs every registry that has a package of the manifest, so set `registryUrls` where it applies to every update of the project, such as in the manager's config, not in `packageRules` for some of its packages.
Pkg clones the registries, and the packages from git URLs, with `git` and the credentials of the host rules for `julia`, as the datasource does.

The locked versions come from the unversioned manifest, or else from the versioned manifest of the newest Julia, such as `Manifest-v1.12.toml`.
A package that the manifest takes from a local path or a git URL, as with `Pkg.develop` or `Pkg.add(url=...)`, has no locked version.

Pkg neither builds the packages, which runs their `deps/build.jl`, nor downloads their artifacts, unless the repository may run package scripts: with `allowScripts=true` and `ignoreScripts=false`, Pkg does both.

To see what Pkg does, set `JULIA_DEBUG` to `Pkg` with [`env`](../../../configuration-options.md#env), which needs `JULIA_DEBUG` in [`allowedEnv`](../../../self-hosted-configuration.md#allowedenv), or with [`customEnvVariables`](../../../self-hosted-configuration.md#customenvvariables).
