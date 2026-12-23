Used for updating projects that use [nub](https://nubjs.com) as their package manager.
nub is a tool for JavaScript projects and therefore an alternative to managers like npm, pnpm and yarn.

The `nub.lock` file uses the pnpm lockfile v9 format under a nub-specific name, so dependencies resolve through the same npm datasource as the `npm` and `bun` managers.

If a `package.json` is found to be part of `nub` manager results then the same file will be excluded from the `npm` manager results unless an npm/pnpm/yarn lock file is also found.

Nub engine and `packageManager` pins are looked up from the npm package `@nubjs/nub`.

### Lock file updates

Renovate regenerates `nub.lock` with `nub install --lockfile-only --no-frozen-lockfile --minimum-release-age=0`.
`--no-frozen-lockfile` is required because nub freezes the lockfile in CI.
`--minimum-release-age=0` lets the rewrite use the version Renovate already selected, including versions still inside nub's default 24-hour age gate.
Lock file maintenance uses the same command after deleting `nub.lock`, so transitive re-resolution also bypasses that age gate.

### Catalogs

Renovate supports [nub catalogs](https://nubjs.com/docs/install), which let you share dependency versions across workspace packages.
Catalog definitions are extracted from the root `package.json`, whether defined at the top level or nested under the `workspaces` object:

<!-- schema-validation-disable-next-block -->

```json
{
  "workspaces": {
    "packages": ["packages/*"],
    "catalog": {
      "react": "^19.0.0"
    },
    "catalogs": {
      "testing": {
        "jest": "30.0.0"
      }
    }
  }
}
```

The default catalog can be written as `catalog` or as `catalogs.default`.
If a catalog is defined in more than one place, Renovate merges the definitions.
When the same dependency appears more than once in a catalog, Renovate keeps one entry, in this order of precedence:

1. `workspaces.catalog`
1. `workspaces.catalogs`
1. top-level `catalog`
1. top-level `catalogs`

Renovate does not create `replacement` updates for catalog entries, because workspace packages reference each entry by its package name.
Workspace packages that depend on a catalog with the `catalog:` protocol are updated through those root catalog entries.
