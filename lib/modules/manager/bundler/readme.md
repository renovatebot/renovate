Renovate uses the `bundler` manager to extract dependencies from `Gemfile` and `Gemfile.lock` files.

### Vendored gems

If there is a `vendor/cache` directory next to the `Gemfile`, Renovate also updates the vendored gems.
After updating the `Gemfile.lock`, Renovate runs `bundler cache --no-install` and commits the changed files in `vendor/cache` in the same PR.

Bundler reads its settings from the repository, so configure them in a committed `.bundle/config`.
For example, set `cache_all_platforms` to `true` if you vendor gems for more than one platform, because Renovate runs on Linux and Bundler only caches the gems for the current platform by default.

Renovate only looks for the default `vendor/cache` directory.
If you set a different directory with the Bundler `cache_path` setting, Renovate does not update the vendored gems.

### Authenticating private registry

If:

- you need Bundler to authenticate to a private registry
- _and_ that private registry is _not_ on the same host as Renovate (your GitHub/GitLab/etc)

Then you should authenticate Renovate with `hostRules`.
For example:

```json
{
  "hostRules": [
    {
      "matchHost": "private-registry.company.com",
      "hostType": "rubygems",
      "token": "abc123"
    }
  ]
}
```

Important notes:

- `hostType` is a required field, set `hostType=rubygems`
- If you use the same registry for more than one package type, you may need more than one `hostRules` entry
- Instead of `token`, you can use a `username` and `password`

To avoid committing raw secrets to your repository, either:

- If self-hosting: add the `hostRules` to your self-hosted config file, instead of the repository configuration file, or
- If using the Mend Renovate app: use the [`encrypted`](../../../configuration-options.md#encrypted) config option
