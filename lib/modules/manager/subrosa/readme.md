Renovate reads crates.io requirements in the native dependency tables of `subrosa.toml`.
It finds workspace locks above member manifests. It calls `sr update` to regenerate each domain lock.
The resolver applies the workspace's publisher and minimum publish age policy.
