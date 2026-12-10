The `maven` manager focuses on extracting dependencies from `pom.xml`.
It uses the official Maven versioning scheme.
XML files must declare official namespaces to be parsed correctly (see Maven documentation on [`pom.xml`](https://maven.apache.org/pom.html), [`extensions.xml`](https://maven.apache.org/configure.html#mvn-extensions-xml-file)).

It also supports [Image Customizations](https://docs.spring.io/spring-boot/maven-plugin/build-image.html#build-image.customization) of `spring-boot`'s OCI packaging.
Usage of `registryAliases` is possible only for container image references.

### maven-lockfile

Maven has no lock file format of its own.
Renovate can regenerate the `lockfile.json` files of [maven-lockfile](https://github.com/chains-project/maven-lockfile), a third-party plugin that is not part of Apache Maven.
To do so, Renovate runs this command in the root project's directory:

```sh
mvn --batch-mode --no-transfer-progress -Dmaven.repo.local=<cacheDir>/__renovate-private-cache/maven-repository io.github.chains-project:maven-lockfile:<version>:generate
```

Running this command needs `mavenLockfile` in the self-hosted `allowedUnsafeExecutions` setting.

#### Private repositories and mirrors

##### Credentials from Renovate host rules

To generate maven-lockfile lock files from private repositories, `mvn` needs credentials.
`mvn` cannot read Renovate's `hostRules`, so Renovate passes their credentials to it:

1. Renovate finds the repositories and mirrors in your `pom.xml` files and in `settings.xml`, `.mvn/settings.xml` or `.m2/settings.xml`
1. Renovate looks up a `maven` host rule for each repository URL
1. For each match, Renovate writes a `<server>` with the repository's `id` to a temporary settings file
1. Renovate adds `--global-settings <file>` to the `mvn` command that generates the lock files, so Maven reads that file

The settings file reads the credentials from environment variables, so no secret is written to disk.

##### Credentials from a committed settings file

You can instead commit a settings file that reads credentials from environment variables:

```xml title=".mvn/settings.xml"
<settings>
  <servers>
    <server>
      <id>my-repository</id>
      <!-- Secrets, such as GitHub Actions secrets in CI. Renovate reads them from the variables passed using `customEnvVariables`. -->
      <username>${env.MY_REPOSITORY_USERNAME}</username>
      <password>${env.MY_REPOSITORY_PASSWORD}</password>
    </server>
  </servers>
</settings>
```

Select it with two lines in `.mvn/maven.config`:

```text title=".mvn/maven.config"
--settings
.mvn/settings.xml
```

Then pass the variables to `mvn` with the self-hosted [`customEnvVariables`](../../../self-hosted-configuration.md#customenvvariables) setting, or with the repository `env` setting for variables listed in [`allowedEnv`](../../../self-hosted-configuration.md#allowedenv).
For a server with the same `id`, this file takes precedence over the one Renovate writes.

### Limitations

Currently maven properties are not supported for buildpack related dependencies.
