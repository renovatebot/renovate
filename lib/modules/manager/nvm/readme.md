Simply keeps the `.nvmrc` file updated.

The Node version of the `.nvmrc` file is also used for artifact updates of other managers in the same directory and below, see [`constraints`](../../../configuration-options.md#constraints).
An alias like `lts/*` or `node` is not used, and stops a Node version of a parent directory from applying.
The file in the deepest directory applies, and if `.nvmrc` and `.node-version` are in the same directory, `.nvmrc` takes precedence.
