# Forgejo

Renovate supports [Forgejo](https://forgejo.org).

## Authentication

First, [create a Personal Access Token (PAT)](https://forgejo.org/docs/latest/user/api-usage/#authentication) for the Renovate account.
The Renovate account should have full name and email address configured.
Then let Renovate use your PAT by doing _one_ of the following:

- Set your PAT as a `token` in your `config.js` file
- Set your PAT as an environment variable `RENOVATE_TOKEN`
- Set your PAT when you run Renovate in the CLI with `--token=`

You must set `platform=forgejo` in your Renovate config file.

The PAT should have these permissions:

| Scope          | Permission       | Valid for Forgejo versions     | Notes                                 |
| -------------- | ---------------- | ------------------------------ | ------------------------------------- |
| `repo`         | `Read and Write` | all                            |                                       |
| `user`         | `Read`           | all                            |                                       |
| `issue`        | `Read and Write` | `>= 1.20.0`                    |                                       |
| `organization` | `Read`           | `>= 1.20.0`                    | Required to read org labels and teams |
| `email`        | `Read`           | `<= 1.19.3`                    |                                       |
| `misc`         | `Read`           | Only for `1.20.0` and `1.20.1` |                                       |

If you use Forgejo packages, add the `read:packages` scope.

## Unsupported platform features/concepts

- **`platformAutomerge` (`true` by default) for platform-native automerge not supported**: Forgejo versions older than v10.0.0 do not support required branch autodelete for automerge.

## Features awaiting implementation

- none

## Platform commits

If you set [`platformCommit`](../../../configuration-options.md#platformcommit) to `enabled` and your Forgejo instance is v16.0.0 or newer, Renovate creates its commits with the Forgejo [contents API](https://code.forgejo.org/api/swagger#/repository/repoChangeFiles) instead of pushing with `git`.
Forgejo then creates the commit, and signs it with the instance key if [commit signing](https://forgejo.org/docs/latest/admin/advanced/signing/) is configured.
On older Forgejo versions Renovate pushes with `git`, as if `platformCommit` was `disabled`.

The Renovate account is the commit author and committer, and Renovate's `gitAuthor` is ignored.

The contents API can only create, update and delete regular files.
Renovate falls back to a normal `git` push for a commit that:

- adds or changes an executable file, a symlink or a submodule
- changes the type or mode of a file
- is not based on the current head of the base branch

Renovate also falls back to `git` when the contents API request fails.

## Repo autodiscover

Renovate can discover repositories on Forgejo using the `autodiscover` feature.
Repositories are ignored when one of the following conditions is met:

- The repository is a `mirror`
- We do not have push or pull permissions to that repository
- Pull requests are disabled for that repository

You can change the default server-side sort method and order for autodiscover API.
Set those via [`autodiscoverRepoSort`](../../../self-hosted-configuration.md#autodiscoverreposort) and [`autodiscoverRepoOrder`](../../../self-hosted-configuration.md#autodiscoverrepoorder).
Read the [Forgejo swagger docs](https://code.forgejo.org/api/swagger#/repository/repoSearch) for more details.

## Merge style

Renovate uses the repository's default merge style if allowed; if the default
merge style is not an allowed merge style, renovate falls back to an allowed
merge style as per an order chosen to minimize commits. If no merge style is
allowed, the repository is blocked.
