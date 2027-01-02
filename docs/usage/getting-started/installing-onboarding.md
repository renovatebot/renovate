# Installing and onboarding Renovate into repositories

## About the security and privacy of installing Renovate

Read the [Security and Permissions](../security-and-permissions.md) page to learn more about:

- Renovate's security stance
- What to do if you need to use certified software
- The security/disclosure process
- Permissions
- Privacy

## Repository installation

Renovate administrators can configure Renovate to either "autodiscover" installed repositories, or configure a fixed list of repository names to operate on.

If the administrator has configured a fixed list of repositories then the only way to "install" Renovate on an extra repository is for it to be manually added for the next run or restart.

Otherwise, the process for adding new repositories to a Renovate installation can vary:

- Most commonly, you run Renovate as a dedicated account with global config option `autodiscover` set to `true`, meaning that it will run on every repository which it is been granted access to
- If using a GitHub App (including the Mend Renovate app) then you can install the app into a user or organization account and select either "All repositories", or "Select repositories" and pick them manually

### Hosted GitHub.com App

Follow these steps to install and enable the Mend Renovate app:

First, navigate to [https://github.com/apps/renovate](https://github.com/apps/renovate) and select the Install button:

![The Mend Renovate app install button](../assets/images/github-app-install.png){ loading=lazy }

The only choice you need to make is whether to run Renovate on all repositories or on selected repositories:

![Repository select screen for the Mend Renovate app](../assets/images/github-app-choose-repos.png){ loading=lazy }

Renovate will ignore any repositories that do not have known package files, as well as any forks, so you can enable Renovate for all your repositories with no problems.
That said, most people run Renovate on selected repositories.
Unfortunately GitHub does not offer a "select all except X, Y, Z" option, so you must select each repository where you want Renovate to run.

Once you are done selecting repositories for Renovate to run on, select the green Install button at the bottom of the page and Renovate will be enabled for those repositories and start the onboarding process.

!!! note
  If you are using the Mend Renovate app then it has a custom behavior for forked repositories.
  If you choose "All repositories" when installing then forked repositories will be skipped by default, while if you choose "Select repositories" then they will be processed by Renovate even if they are a fork.

### Hosted GitLab.com App

Mend relaunched the Mend Renovate app for GitLab.com in July 2026, using a more secure architecture than the original version.

You can set it up [by following these instructions](https://docs.mend.io/integrations/latest/install-mend-developer-platform-for-gitlab-com) when logging into [the Mend Developer Platform](https://developer.mend.io).

We currently only support installing the app on a Group on GitLab.com.
We do have plans to support User installations, but we do not have any planned timelines.

### Self-hosting on Windows

We recommend you set [`core.autocrlf = input`](https://git-scm.com/docs/gitattributes#_text) in your Git config.
You can do this by running this Git command:

```bash
git config --global core.autocrlf input
```

This prevents the carriage return `\r\n` which may confuse Renovate.
You can also set the line endings in your repository by adding `* text=auto eol=lf` to your `.gitattributes` file.

## Repository onboarding

Once you have enabled Renovate on a repository, you will get a "Configure Renovate" Pull Request looking something like this:

![Onboarding PR from Renovate](../assets/images/onboarding.png){ loading=lazy }

!!! note
  If you self-host Renovate, and want to add the rebase/retry checkbox to Renovate's onboarding PRs: enable the [`onboardingRebaseCheckbox` config option](../self-hosted-configuration.md#onboardingrebasecheckbox) first.

### No risk onboarding

Conveniently, Renovate will not make any changes to your repository or raise any further Pull Requests until after you _merge_ the onboarding Pull Request.
If there is anything about the Pull Request that you do not like or understand, take your time to read the [documentation](../index.md) or ask questions on the [discussions forum on GitHub](https://github.com/renovatebot/renovate/discussions) and merge the PR only once you are satisfied with the result.

You can edit your Renovate configuration **within the `renovate/configure` branch** and Renovate will keep updating the description in the PR to match, so you can work on the config until you are satisfied with the results.

If you wish to opt-out of having Renovate run for your repo, simply close the onboarding Pull Request without merging it.
This action is reversible - you can re-request an onboarding PR by renaming the (closed) onboarding PR, or you can commit a Renovate configuration file to your default branch to manually onboard.

### Check for warnings

If you have any Warnings or Errors listed, see if you need or want to make any changes to fix them.
Warnings and errors should be fixed on the base branch (e.g. `main`) so that Renovate can recreate its Configure Renovate PR on its next cycle.

### Configuration location

The "Configure Renovate" PR will include a `renovate.json` file in the root directory, with suggested default settings.
If you do not want a `renovate.json` file in your repository you can use one of the following files instead:

- `renovate.json5`
- `.github/renovate.json`
- `.github/renovate.json5`
- `.gitlab/renovate.json`
- `.gitlab/renovate.json5`
- `.renovaterc`
- `.renovaterc.json`
- `.renovaterc.json5`
- `package.json` (deprecated)

Or in a custom file present within the [`configFileNames`](../self-hosted-configuration.md#configfilenames).
Renovate first checks all the files in the `configFileNames` array before checking from the above file list.

#### package.json

!!! warning
  This approach has been deprecated and will be removed in a future release.

You can add the same settings to a `"renovate"` section in your `package.json` file instead.
The `package.json` file must be located at the root of your repository.
This is handy if you are already using a `package.json` file anyway, e.g. when you are working on a JavaScript project.
The configuration in your `package.json` will apply to the whole project (this includes other, nested `package.json` files).

### Customized defaults

Renovate provides a `renovate.json` file, with default settings that will work for most cases.
Sometimes Renovate detects that an override to these defaults is needed, and will add this override automatically, such as:

- Automatically enabling Angular-style semantic commits if your repository uses them
- Determining whether to use dependency range pinning depending on the detected project type (app vs library)

### Common overrides

Please check the docs on this website for an exhaustive Configuration Reference.
To help you get started, here are some of the most commonly changed (overridden) configuration settings:

- **rangeStrategy**: By default (with zero config) it is `"replace"` but the `"config:recommended"` preset overrides it to `"auto"`. Some prefer `"bump"`.
- **labels**: Labels to assign to Pull Requests
- **assignees**: GitHub user(s) to assign the Pull Requests to

Renovate will update your PR description each time it finds changes.

### Merge

Once you are done checking and configuring in your Configure Renovate PR, it is time to merge it to enable the real Pull Requests to begin.

## Repository re-configuration

There will be times when you need to change your Renovate config.
There are two recommended approaches:

- Reconfigure via PR
- Nuke the config and re-onboard

### Reconfigure via PR

If you want to make config edits directly, follow these steps:

1. Create a new branch named `renovate/reconfigure`
1. Edit your Renovate configuration file
1. Create a pull request from the `renovate/reconfigure` branch
1. Run renovate on your repository(if self-hosted), or wait for the hosted app to process the changes
1. Renovate will comment on your PR, outlining the expected changes from your modified configuration
1. You can continue to edit the configuration file in the same PR, and Renovate will update its comment accordingly
1. If you only want to validate your configuration changes, check out: [Validate your config](../config-validation.md)

!!! note
  The reconfigure branch is only meant for changes to your Renovate configuration.
  Renovate reads the config from the reconfigure branch, but extracts dependencies from your default branch.
  Any other file changes in the reconfigure branch, like new package files or dependency versions, are not extracted and do not show in the comment.

### Nuke config and re-onboard

Perhaps you really liked the interactive onboarding PR and want to use it again.
You can follow the steps below to nuke the config and get a new PR.
Any existing Renovate PRs will be closed after you have completed these steps.

1. Find your original `Configure Renovate` PR
1. Rename the original PR to something else, e.g. `Configure Renovate - old`
1. Remove the current Renovate configuration file (e.g. `renovate.json`) from your mainline branch

Following these steps will trick Renovate into thinking that your repository was _never_ onboarded, and will trigger a new "Configure Renovate" PR.
If you are using the Mend Renovate app and you do not get a new onboarding PR within a few hours, then please create a Discussions post to request staff trigger it manually.
