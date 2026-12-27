Configuration for Maven Wrapper updates.
Changes here affect how Renovate updates the version of Maven in the wrapper, not how it uses the wrapper.

### Trust model for Maven Wrapper updates

When the Maven Wrapper itself is updated, Renovate runs `./mvnw wrapper:wrapper` from the repository, which can execute arbitrary code.

Self-hosted administrators must explicitly allow this by including `mavenWrapper` in the global [`allowedUnsafeExecutions`](../../../self-hosted-configuration.md#allowedunsafeexecutions) setting.
When `mavenWrapper` is not allowed, Maven Wrapper updates skip the artifact update, so `mvnw`, `mvnw.cmd` and the wrapper JAR are left unchanged.

### Private registry authentication

If the Maven wrapper downloads artifacts from a private registry, Renovate can pass credentials to the wrapper command automatically.

When Renovate finds a custom repository URL in the wrapper configuration, it looks for matching `hostRules` with `hostType: "maven"` and passes the credentials to the wrapper command.

Both `username` and `password` must be set in the host rule for authentication to apply.

Example `hostRules` configuration:

```json
{
  "hostRules": [
    {
      "matchHost": "private-registry.example.com",
      "hostType": "maven",
      "username": "renovate-bot",
      "password": "{{ secrets.MAVEN_PASSWORD }}"
    }
  ]
}
```

To learn more about how to securely provide credentials, see [Private package support](../../../getting-started/private-packages.md).
