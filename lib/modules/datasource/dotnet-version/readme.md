This datasource returns releases of the .NET Runtime and SDK.
It only accepts dependencies with the name `dotnet-sdk` or `dotnet-runtime`.

Releases which Microsoft marks with `"security": true` in the release metadata get `isSecurityRelease` set.
You can match updates which include such a release with `matchJsonata: ["isSecurityRelease"]`.
The new version always counts if it is marked.
When release dates are known, releases between the current and the new version only count if they were published after the current version, and not after the new version.
When Renovate selects a version under `minimumReleaseAge`, `isSecurityRelease` describes each candidate release itself.
