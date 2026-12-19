Used for updating bun projects.
Bun is a tool for JavaScript projects and therefore an alternative to managers like npm, pnpm and Yarn.

If a `package.json` is found to be part of `bun` manager results then the same file will be excluded from the `npm` manager results unless an npm/pnpm/Yarn lock file is also found.

### Catalogs

Renovate supports [Bun catalogs](https://bun.sh/docs/install/catalogs), which let you share dependency versions across workspace packages.
Catalog definitions are extracted from the root `package.json`, whether defined at the top level or nested under the `workspaces` object:

<!-- schema-validation-disable-next-block -->

```json
{
  "catalog": {
    "react": "^19.0.0"
  },
  "catalogs": {
    "testing": {
      "jest": "30.0.0"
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

### Registry configuration for lockfile updates

When Renovate updates a `bun.lock` or `bun.lockb` file, it writes a temporary `.npmrc` beside the lockfile, where `bun install` runs.
That file combines the `npmrc` of your repository config (or of the `bun` manager config), honoring `npmrcMerge`, with the `.npmrc` beside the lockfile and the credentials of your `hostRules`.

Bun installs every dependency of a lockfile at once, so an `npmrc` set in `packageRules`, an update type such as `major`, `lockFileMaintenance` or `group` does not apply to the lockfile update.
Put the registry settings the lockfile install needs in the repository or `bun` manager `npmrc`, or in the `.npmrc` beside the lockfile.

Renovate filters the `.npmrc` beside the lockfile like the `npm` manager does: it drops a top-level `package-lock` setting and, unless `exposeAllEnv` is enabled, every top-level setting that references an environment variable, such as `@scope:registry=${PRIVATE_REGISTRY}`.
Write registry mappings in that file with literal URLs, and give Renovate the credentials with `hostRules`.
