The [`nix`](https://github.com/NixOS/nix) manager supports:

- [`lockFileMaintenance`](../../../configuration-options.md#lockfilemaintenance) updates for `flake.lock`
- root input updates in `flake.nix` and `flake.lock` for Git, GitHub, GitLab, SourceHut, and Nix channel sources
- versioned refs in HTTPS tarball archives of the form `https://host/owner/repo/archive/<ref>.tar.gz`

Renovate can update URLs declared directly:

```nix
inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
```

Renovate can also update a simple attribute set when `url` is its first member:

```nix
inputs.nixpkgs = {
  url = "github:NixOS/nixpkgs/nixos-unstable";
};
```

Complex Nix expressions and attribute sets where another member appears before `url` are not updated.
FlakeHub inputs are not supported because FlakeHub version constraints require registry-specific version lookup.

When Renovate changes the ref or pinned revision of an input in `flake.nix`, it updates `flake.lock` for that input.
For inputs tracking a branch whose ref stays the same, use `lockFileMaintenance` to refresh the locked revision.

For specifying `packageRules` it is important to know how `depName` and `packageName` are defined for nix updates:

- The `depName` field is equal to the Nix flake input name, for example `nix.inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";` has the `depName` of `nixpkgs`
- The `packageName` field is equal to the fully-qualified root URL of the package source, for example `https://github.com/NixOS/nixpkgs` for the above example
