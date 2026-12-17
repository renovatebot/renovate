Docker images do not really have _versions_, instead they have "tags".
Tags are often used by Docker image authors as a form of versioning.

Renovate tries to follow the most common _conventions_ that are used to tag Docker images.
In particular, Renovate treats the text after the first hyphen as a type of platform/compatibility indicator.

For example, many images have releases with the `-alpine` suffix.
The official `node` Docker image has tags like `12.15.0-alpine` which is _not_ compatible with `12.15.0` or `12.15.0-stretch`.
Users on `-alpine` do not want updates to `12.16.0` or `12.16.0-stretch`.
Those users only want upgrades to `12.16.0-alpine` and not `12.16.0` or `12.16.0-stretch`.

Renovate also updates the operating system release inside the suffix, but never downgrades it.
For example, `1.25.0-alpine3.23` can be upgraded to `1.26.0-alpine3.24` or `1.25.0-alpine3.24`, but not to `1.26.0-alpine3.22`.
This works for these parts of the suffix (separated by hyphens):

- versioned OS names: `alpine`, `almalinux`, `amazonlinux`, `centos`, `debian`, `fedora`, `rockylinux`, `ubi` and `ubuntu`, like `alpine3.23-slim` or `ubuntu22.04`; the version must keep its number of parts
- released Debian and Ubuntu codenames, like `slim-bookworm` to `slim-trixie` or `jdk-jammy` to `jdk-noble`

All other parts of the suffix must stay the same, so versioned tokens like `python3.12` or `ltsc2022` are never changed.

Updates which only change the operating system get the `os` update type, which `packageRules` can match with `"matchUpdateTypes": ["os"]`.
By default, Renovate updates either the release or the operating system, in separate PRs.
Set [`separateOsUpdates`](../../../configuration-options.md#separateosupdates) to `false` to also get updates that change both.

Similarly, a user on `12.14` expects to be upgraded to `12.15` and not `12.15.0`.

**What type of versioning is used?**

Docker image authors can use whatever tag they want, it is a "wild west".
Docker tags do not always follow SemVer.
This means that Renovate tries to accept and sort SemVer-like versions, but this will not always work.

You may need to help Renovate and create your own rules for some Docker images.
For example:

```json
{
  "packageRules": [
    {
      "matchDatasources": ["docker"],
      "matchPackageNames": ["badly-versioned-docker-image"],
      "versioning": "loose"
    }
  ]
}
```

**Are ranges supported?**

No.
You may think a tag like `12.15` also means `12.15.x`, but it is a tag of its own.
The `12.15` tag may or may not point to any of the available `12.15.x` tags, including `12.15.0`.

**Are commit hashes supported?**

No, Renovate ignores Docker image tags that look like a Git commit hash.
