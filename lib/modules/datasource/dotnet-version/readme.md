This datasource returns releases of the .NET Runtime and SDK.
It only accepts dependencies with the name `dotnet-sdk` or `dotnet-runtime`.

Releases which Microsoft marks with `"security": true` in the release metadata get `isSecurityRelease` set.
You can match updates which include such a release with `matchJsonata: ["isSecurityRelease"]`.
When release dates are known, only releases published after the current version, and not after the new version, count.
When Renovate selects a version under `minimumReleaseAge`, `isSecurityRelease` describes each candidate release itself.
