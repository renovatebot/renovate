# Creating/editing Renovate presets

Renovate comes with default presets that you can find in the [`lib/config/presets/internal`](https://github.com/renovatebot/renovate/tree/main/lib/config/presets/internal) directory.
You can suggest changes to the presets with a pull request.

Follow the rules below to increase the chance that your pull request gets merged.

## Adding a preset

The internal presets are generated from data files. Add the preset to the appropriate data file rather than creating a new TypeScript preset module.

### Replacement presets

Add an entry to [`lib/data/replacements.json`](https://github.com/renovatebot/renovate/blob/main/lib/data/replacements.json). The entry name becomes the preset name after `replacements:`, so use a short, lowercase, kebab-case description of the old and new package names.

Each entry needs a description and one or more package rules. At minimum, set `matchDatasources`, `matchPackageNames`, `replacementName`, and usually `replacementVersion`. Add `matchCurrentVersion` when only some versions should be migrated.

For example:

```json configType=none
{
  "old-package-to-new-package": {
    "description": "`old-package` was renamed to `new-package`.",
    "packageRules": [
      {
        "matchCurrentVersion": ">=2.0.0 <3.0.0",
        "matchDatasources": ["npm"],
        "matchPackageNames": ["old-package"],
        "replacementName": "new-package",
        "replacementVersion": "3.0.0"
      }
    ]
  }
}
```

Use the datasource and version constraints that apply to the packages being replaced. If one replacement rule covers several old packages, list them together; otherwise add separate rules for different version ranges or replacement versions.

`lib/config/presets/internal/replacements.preset.ts` loads this file and includes every replacement preset in `replacements:all`. The separate `PresetTemplate` helpers in that file are for the few generated groups that need special handling.

### Monorepo presets

Add the group to [`lib/data/monorepo.json`](https://github.com/renovatebot/renovate/blob/main/lib/data/monorepo.json), in the section that matches how its packages are identified:

- `repoGroups`: source repository URLs. A string or an array of strings becomes `matchSourceUrls`.
- `orgGroups`: source organization URLs. Renovate appends `**` to each URL before creating `matchSourceUrls`.
- `patternGroups`: package-name patterns. A string or an array becomes `matchPackageNames`; regular expressions use the same `/.../` syntax as other Renovate package patterns.

For example, a repository group with one source URL looks like this:

```json configType=none
{
  "repoGroups": {
    "example": "https://github.com/example/example"
  }
}
```

A package-name pattern group looks like this:

```json configType=none
{
  "patternGroups": {
    "example": ["@example/core", "@example/cli"]
  }
}
```

The group key becomes the preset name after `monorepo:`. Use lowercase kebab-case unless an established upstream name requires otherwise. `lib/config/presets/internal/monorepos.preset.ts` converts these entries into presets automatically.

### Before opening a pull request

1. Check that the package names, datasource, source URLs, and version ranges are current and scoped to the intended packages.
2. Validate the JSON and run the focused preset checks:

   ```bash
   pnpm check --all lib/data/replacements.json lib/config/presets/internal/replacements.preset.spec.ts
   pnpm check --all lib/data/monorepo.json lib/config/presets/internal/monorepos.spec.ts
   ```

3. If you rename or remove an existing preset, also add the appropriate compatibility entry described below.

## General rules

1. Avoid creating presets for problems which can be fixed upstream
1. The internal preset should help a significant number of Renovate users

### Specific rules

#### Group presets

We have multiple kinds of `group:` presets, with different rules.

##### Rules for `group:monorepos` preset

1. Only group dependencies that _must_ be updated together

##### Rules for `group:recommended` presets

1. The `group:recommended` preset is for related dependencies which are not from a monorepo but which usually need to be updated together (as separate PRs may each break)

##### Rules for `group:*` presets

1. Finally, any other `group:*` presets can be added if they are beneficial to a wide number of users
1. They do not need to be added to `group:recommended`, meaning that users will "opt in" to them one-by-one and _not_ get them automatically from `config:recommended`, which includes `group:monorepos` and `group:recommended`

#### Rules for replacement presets

1. Replacement PRs should ideally propose a replacement only once the user is on a compatible version, by specifying a compatible `matchCurrentVersion` constraint
1. If no compatible replacement upgrade is possible, it is acceptable to propose an incompatible one (e.g. a major version upgrade)
1. Replacements should update the user to the first recommended version of the new dependency and not include any new changes - whether breaking or not - if they can be avoided, in short: pin the new version

If possible, replacement presets should give the user a replacement version that is _functionally identical_ to the _last version_ under the _old_ name.
We only want a user's tests to fail because of _broken references_ to the old package name, and not because the maintainer(s) changed the _behavior_ of the package.

#### Rules for monorepo presets

1. The primary use case of monorepo presets is finding packages from the same origin source repository which should be updated together
1. Packages from the same repository which are developed and versioned independently do not need to be grouped as a monorepo, but in many cases we still do
1. Packages from separate repositories but which are released together and dependent on each other may also be added to the "monorepo" definitions even if not strictly true

#### Rules for migrating presets

1. Removing a preset: Add the preset name to the `removedPresets` object in [`presets/common`](https://github.com/renovatebot/renovate/blob/main/lib/config/presets/common.ts#L1) and set its value to `null`
1. Renaming a preset: Add the old preset name to the `removedPresets` object in [`presets/common`](https://github.com/renovatebot/renovate/blob/main/lib/config/presets/common.ts#L1) and set its value to the new preset name
1. Renaming a monorepo preset: Add the old monorepo name to the `renamedMonorepos` object in [`presets/common`](https://github.com/renovatebot/renovate/blob/79f0888ebff8034ee80c905ceaca0811ddc1c8b8/lib/config/presets/common.ts#L50) and set its value to the new monorepo name
