Extracts dependencies from `elm.json` files.

### Version formats

Applications use exact versions (e.g., `1.0.0`), while packages use the Elm range constraint format (e.g., `1.0.0 <= v < 2.0.0`).
Both formats are supported by the `elm` versioning module.

### Dependency graph of applications

Applications list their whole dependency graph, including indirect dependencies, with exact versions.
Renovate does not resolve this graph, it only updates the version of the dependency in `elm.json`.

After each update, Renovate checks the updated `elm.json` against the `elm.json` that each listed package version has published on `package.elm-lang.org`.
If the update would need other dependencies to be added or changed, Renovate reports an artifact error instead of creating an invalid `elm.json`.
In that case, update the dependencies manually, for example with [`elm-json`](https://github.com/zwilias/elm-json).
