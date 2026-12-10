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

### Limitations

Currently maven properties are not supported for buildpack related dependencies.
