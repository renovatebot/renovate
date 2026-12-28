Renovate updates apk packages in an [apko](https://github.com/chainguard-dev/apko) image configuration.

### Package files

Renovate reads `contents.packages` from `apko.yaml` and `apko.yml`.
Package specs use the [`apk` datasource](../../datasource/apk/index.md) and [`apk` versioning](../../versioning/apk/index.md).

`contents.repositories` and `contents.build_repositories` become registry URLs, one per architecture.
Renovate ignores `contents.runtime_repositories`.
An `archs` list of `all`, or a missing `archs` list, uses the default architectures of apko.

Renovate does not follow `include`.
Packages in an included file are extracted only when that file is read on its own.

### Lock file

When the lock file already exists, Renovate runs `apko lock` to regenerate it.
The default `managerFilePatterns` only match `apko.yaml` and `apko.yml`, so the lock file is `apko.lock.json`. With a custom pattern for another name, such as `base.yaml`, it is `base.lock.json` (the supported lock files list only shows `apko.lock.json`).
Renovate does not create a lock file that is absent.

`apko lock` moves every unversioned package and every transitive package to the newest version.
[`minimumReleaseAge`](../../../configuration-options.md#minimumreleaseage) does not apply to those packages.

Set [`constraints.apko`](../../../configuration-options.md#constraints) to the apko release Renovate should install.
