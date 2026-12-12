This datasource returns NodeJS releases from [nodejs.org](https://nodejs.org/dist/index.json) API.

Releases which are marked with `"security": true` in the index get `isSecurityRelease` set.
You can match updates which include such a release with `matchJsonata: ["isSecurityRelease"]`.
When release dates are known, only releases published after the current version, and not after the new version, count.
When Renovate selects a version under `minimumReleaseAge`, `isSecurityRelease` describes each candidate release itself.
