Pub versioning follows the Dart [Semantic Versioning](https://dart.dev/tools/pub/versioning) and [`pub_semver`](https://pub.dev/packages/pub_semver) specification.

Pub constraints support `any`, standalone caret ranges (`^x.y.z`), exact versions (`x.y.z`), and whitespace-separated comparison operators (`<`, `>`, `<=`, `>=`).
Operators specific to npm such as `~`, `=`, `||`, `*`, `x`, and hyphen ranges are not valid in Pub.

**Build identifier ordering**

Unlike standard SemVer, `pub_semver` orders build identifiers (`+...`).
A version with a build identifier is greater than the same version without one, and build identifiers are compared dot-separated part by part (numeric parts numerically, numeric before non-numeric):

- `2.4.5+2 > 2.4.5+1 > 2.4.5`
- `1.0.0-rc.1+build.1 > 1.0.0-rc.1`
- `2.4.5` is not equal to `2.4.5+1`, and `<=2.4.5` does not match `2.4.5+1`

**Pre-1.0 caret and breaking rules**

In `pub_semver`, `Version.nextBreaking` increments the minor version for any `0.x.y` release (including `0.0.x`), and increments the major version for `>=1.0.0`.
Accordingly:

- `^0.0.1` means `>=0.0.1 <0.1.0` (admitting `0.0.2`), unlike `npm` and `cargo` where `^0.0.1` means `>=0.0.1 <0.0.2`
- `0.0.1` to `0.0.2` and `0.1.0` to `0.1.1` are non-breaking, while `0.0.1` to `0.1.0`, `0.1.0` to `0.2.0`, and `0.1.0` to `1.0.0` are breaking

**`any` wildcard**

Pub supports `any` as an unconstrained version range (equivalent to `*`).
