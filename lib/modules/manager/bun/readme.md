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
