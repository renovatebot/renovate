Configuration for Gradle Wrapper updates. Changes here affect how Renovate updates the version of gradle in the wrapper, not how it uses the wrapper.

Renovate will only run the Gradle Wrapper's `wrapper` task (via `./gradlew` or `gradlew.bat`) if the self-hosted administrator configures [`allowedUnsafeExecutions`](../../../self-hosted-configuration.md#allowedunsafeexecutions) to include the `gradleWrapper` option.
Without it, Renovate still updates `gradle-wrapper.properties`, including `distributionSha256Sum`, and the `wrapper` task configuration in your build file, but `gradle-wrapper.jar`, `gradlew` and `gradlew.bat` stay at their current version.
