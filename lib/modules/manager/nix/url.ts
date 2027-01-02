import { regEx } from '../../../util/regex.ts';

export const gitRefPrefix = regEx(/^refs\/(?:heads|tags)\//);

// https://github.com/NixOS/nix/blob/master/doc/manual/source/protocols/tarball-fetcher.md#gitea-and-forgejo-support
export const archiveTarballUrl = regEx(
  /^(?<repository>https:\/\/[^/?#]+\/[^/?#]+\/[^/?#]+)\/archive\/(?<ref>[^?#]+)(?<suffix>\.tar\.gz(?:[?#].*)?)$/,
);
