To use the `argocd` manager you must set your own `managerFilePatterns` pattern.
The `argocd` manager has no default `managerFilePatterns` pattern, because there is no common filename or directory name convention for Argo CD YAML files.
By setting your own `managerFilePatterns` Renovate avoids having to check each `*.yaml` file in a repository for a Argo CD definition.

If you need to change the versioning format, read the [versioning](../../../modules/versioning/index.md) documentation to learn more.

Some configuration examples:

```json title="If most .yaml files in your repository are for Argo CD"
{
  "argocd": {
    "managerFilePatterns": ["/\\.yaml$/"]
  }
}
```

```json title="Argo CD YAML files are in a argocd/ directory"
{
  "argocd": {
    "managerFilePatterns": ["/argocd/.+\\.yaml$/"]
  }
}
```

```json title="One Argo CD file in a directory"
{
  "argocd": {
    "managerFilePatterns": ["/^config/applications\\.yaml$/"]
  }
}
```

### OCI Helm charts

Renovate looks up Helm charts stored in OCI registries with the `docker` datasource.
Use [`registryAliases`](../../../configuration-options.md#registryaliases) to map a registry host, for example a pull-through cache, to the registry Renovate should query instead.

Native OCI sources (an `oci://` `repoURL` without a `chart` field, Argo CD v3.1 and later) accept a `targetRevision` of the form `<tag>@<digest>`.
Renovate updates the tag and digest together, and pins the digest if you enable [`pinDigests`](../../../configuration-options.md#pindigests).
Helm repository sources (with a `chart` field) accept a version only, so Renovate never pins their digests.

```yaml title="Native OCI source pinned to a digest"
spec:
  source:
    repoURL: oci://ghcr.io/grafana/helm-charts/grafana-operator
    path: .
    targetRevision: 5.26.0@sha256:ed199fff9f727777762762496c5663047d46fc208889ba568420e3f11e490539
```
