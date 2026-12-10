This datasource is designed to work with the UNPKG CDN, which serves files from packages published to npm.

This datasource uses the public [npm registry](https://registry.npmjs.org/) to look up package versions and the [UNPKG metadata API](https://unpkg.com/#meta-api) to look up Subresource Integrity (SRI) hashes for individual files.

For version lookups, use the npm package name, such as `jquery` or `@popperjs/core`.
For digest lookups, append the file path within the package, such as `jquery/dist/jquery.min.js` or `@popperjs/core/lib/index.js`.
Renovate requests the metadata for the specified version (for example, `https://unpkg.com/jquery@4.0.0?meta`) and returns the matching file's `integrity` value, if available.
