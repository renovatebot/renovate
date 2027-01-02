This datasource lists runner image versions for GitHub Actions workflows.
For GitHub-hosted runners, it uses GitHub's [`runner-images`](https://github.com/actions/runner-images) and [`partner-runner-images`](https://github.com/actions/partner-runner-images) repositories.

Examples: `windows-2025` / `ubuntu-24.04` / `macos-15`.

The `blacksmith-ubuntu` package lists x64 and ARM Ubuntu versions from the [Blacksmith runner catalog](https://docs.blacksmith.sh/blacksmith-runners/overview).
Blacksmith versions are maintained separately from GitHub's `ubuntu` package and have no release timestamps.
If you set `minimumReleaseAge` and require timestamps, Blacksmith updates remain pending.

## Maintenance

### Adding a new version

New runner versions must be added to the datasource with a pull request after the relevant provider lists them.

#### Unstable runners

Unstable runners are tagged as `[beta]` in [the `runner-images` repository's readme](https://github.com/actions/runner-images) and should get the `isStable:false` property in our code.

#### Promoting a version to stable

Once a runner version becomes stable, the `[beta]` tag is removed and the suffix `latest` is added to its YAML label.
We then remove the `isStable:false` property in our code.

### Deprecating a version

Deprecated runners are tagged as `[deprecated]` in [the `runner-images` repository's readme](https://github.com/actions/runner-images) and we should give it the `isDeprecated:true` property.
If a runner is very old, the readme may drop it completely, but we should still give it the `isDeprecated:true` property.
