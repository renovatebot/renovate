# Bazel Central Registry Protocol Buffers

TypeScript decoder for `registry.pb.gz`, the dump of the [Bazel Central Registry](https://registry.bazel.build) published by [bcr-frontend](https://github.com/bazel-contrib/bcr-frontend).

## Proto source

`registry.proto` is a subset of [`bcr.proto`](https://github.com/bazel-contrib/bcr-frontend/blob/main/build/stack/bazel/registry/v1/bcr.proto) that only keeps the fields read by Renovate.
Permalink of the revision used is in the first line of the `.proto` file.

## Code generation

The `.ts` file is generated from this directory:

```bash
# install protoc: https://grpc.io/docs/protoc-installation/
cd lib/modules/datasource/bazel/bcr

protoc \
  --plugin=protoc-gen-ts_proto=$(pnpm --package=ts-proto@1.178.0 dlx -c 'command -v protoc-gen-ts_proto') \
  --ts_proto_opt=esModuleInterop=true \
  --ts_proto_opt=enumsAsLiterals=true \
  --ts_proto_opt=importSuffix=.js \
  --ts_proto_opt=outputEncodeMethods=decode-only \
  --ts_proto_opt=outputJsonMethods=false \
  --ts_proto_opt=outputPartialMethods=false \
  --ts_proto_out=. \
  registry.proto
```

The options match those of the [Hex V2 decoders](../../hex/v2/readme.md), except that `outputJsonMethods=false` also omits `fromJSON`, which neither the datasource nor the tests use.
