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
With [`bumpVersion`](../../../configuration-options.md#bumpversion), the manager also increments the project's `version`.

### Manifests

The manager updates the project's manifests with Pkg: an update sets them to the versions that Renovate updates to, and `lockFileMaintenance` updates all their packages.
These are the manifests that Pkg uses with the project:

- the manifest of the workspace that lists the project in its `[workspace]` `projects`, as in Julia 1.12 and later
- else the file that the project's `manifest` entry names
- else each `JuliaManifest-vX.Y.toml` or `Manifest-vX.Y.toml`, and `JuliaManifest.toml` or `Manifest.toml`

The locked versions come from the unversioned manifest, or else from the versioned manifest of the newest Julia, such as `Manifest-v1.12.toml`.
A package that the manifest takes from a local path or a git URL, as with `Pkg.develop` or `Pkg.add(url=...)`, has no locked version.

To see what Pkg does, set `JULIA_DEBUG` to `Pkg` with [`env`](../../../configuration-options.md#env), which needs `JULIA_DEBUG` in [`allowedEnv`](../../../self-hosted-configuration.md#allowedenv), or with [`customEnvVariables`](../../../self-hosted-configuration.md#customenvvariables).

### Julia version

Pkg runs in the Julia that wrote the manifest, as another Julia would rewrite it: exactly its `julia_version`, or the latest 1.6 for a manifest without `julia_version`, which Julia 1.6 or older wrote.
A manifest written by a nightly build, with a `julia_version` such as `1.14.0-DEV`, fails to update with every `binarySource`, as no Julia release matches it.

With `binarySource=install` or `docker`, Renovate installs that Julia.
A `constraints.julia`, in Julia's compat syntax such as `"~1.10.12"`, replaces the constraint, but must still resolve to that version.

With `binarySource=global`, `julia` on the `PATH` must be that version, or [juliaup](https://github.com/JuliaLang/juliaup) must be installed, and Renovate runs `julia +<version>`.
juliaup needs a channel for that exact version, such as `1.10.12`, even if a `1.10` channel has it: add it with `juliaup add 1.10.12`, or let juliaup add it with `juliaup config autoinstallchannels true`.
Renovate passes `JULIAUP_DEPOT_PATH`, `JULIAUP_SERVER` and `JULIAUP_NIGHTLY_SERVER` on to juliaup.

### Registries and credentials

Pkg finds the packages in General and, with [`allowCustomJuliaRegistries`](../../../self-hosted-configuration.md#allowcustomjuliaregistries), in the other registries of `registryUrls`: those of the updated packages, or for `lockFileMaintenance` those of its branch.
Pkg needs every registry that has a package of the manifest, so set `registryUrls` where it applies to every update of the project, such as in the manager's config, not in `packageRules` for some of its packages.
Pkg clones the registries, and the packages from git URLs, with `git` and the credentials of the host rules for `julia`, as the datasource does.

### Package builds and artifacts

When Pkg adds or updates a package, it normally also builds it, which runs the package's `deps/build.jl`, and downloads its artifacts.
The manager turns both steps off, as a build runs arbitrary code and the manifest needs neither: it replaces the Pkg functions that do them with functions that do nothing.
Pkg runs unchanged only if the repository may run package scripts, with `allowScripts=true` in the self-hosted config and `ignoreScripts=false` in the repository config.
