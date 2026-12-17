import { regEx } from '../../../util/regex.ts';
import { coerceString, stripVersionPrefix } from '../../../util/string.ts';
import { DistroInfo } from '../distro.ts';
import { GenericVersioningApi } from '../generic.ts';
import type { GenericVersion, VersioningApi } from '../types.ts';

export const id = 'docker';
export const displayName = 'Docker';
export const urls = [
  '[Docker tag command](https://docs.docker.com/engine/reference/commandline/tag/)',
];
export const supportsRanges = false;

const versionPattern = regEx(/^(?<version>\d+(?:\.\d+)*)(?<prerelease>\w*)$/);
const commitHashPattern = regEx(/^[a-f0-9]{7,40}$/);
const numericPattern = regEx(/^[0-9]+$/);
// Limited to OS names: other versioned tokens (`python3.12`, `jdk17`, `ltsc2022`) are deliberate pins
const osVersionPattern = regEx(
  /^(?<os>alpine|almalinux|amazonlinux|centos|debian|fedora|rockylinux|ubi|ubuntu)(?<version>\d+(?:\.\d+)*)$/,
);
const distros = {
  debian: new DistroInfo('data/debian-distro-info.json'),
  ubuntu: new DistroInfo('data/ubuntu-distro-info.json'),
};

interface OsRelease {
  os: string;
  release: number[];
}

function parseOsRelease(token: string): OsRelease | null {
  const groups = token.match(osVersionPattern)?.groups;
  if (groups) {
    return { os: groups.os, release: groups.version.split('.').map(Number) };
  }
  const distro = Object.entries(distros).find(
    ([, info]) => info.isCodename(token) && info.isReleased(token),
  );
  return distro
    ? {
        os: `${distro[0]}-codename`,
        release: distro[1].getVersionByCodename(token).split('.').map(Number),
      }
    : null;
}

function compareSuffixToken(token1: string, token2: string): number | null {
  if (token1 === token2) {
    return 0;
  }
  const parsed1 = parseOsRelease(token1);
  const parsed2 = parseOsRelease(token2);
  if (
    !parsed1 ||
    !parsed2 ||
    parsed1.os !== parsed2.os ||
    parsed1.release.length !== parsed2.release.length
  ) {
    return null;
  }
  return (
    parsed1.release
      .map((part, i) => part - parsed2.release[i])
      .find((diff) => diff !== 0) ?? 0
  );
}

function compareSuffixTokens(
  suffix1: string,
  suffix2: string,
): number[] | null {
  const tokens1 = suffix1.split('-');
  const tokens2 = suffix2.split('-');
  if (tokens1.length !== tokens2.length) {
    return null;
  }
  const diffs = tokens1.map((token, i) =>
    compareSuffixToken(token, tokens2[i]),
  );
  return diffs.every((diff): diff is number => diff !== null) ? diffs : null;
}

class DockerVersioningApi extends GenericVersioningApi {
  protected _parse(version: string): GenericVersion | null {
    if (!version) {
      return null;
    }
    if (commitHashPattern.test(version) && !numericPattern.test(version)) {
      return null;
    }
    const versionPieces = stripVersionPrefix(version).split('-');
    const [prefix, ...suffixPieces] = versionPieces;
    const matchGroups = prefix?.match(versionPattern)?.groups;
    if (!matchGroups) {
      return null;
    }

    const { version: ver, prerelease } = matchGroups;
    const release = ver.split('.').map(Number);
    return { release, suffix: suffixPieces.join('-'), prerelease };
  }

  protected override _compare(version: string, other: string): number {
    const parsed1 = this._parse(version);
    const parsed2 = this._parse(other);
    // istanbul ignore if
    if (!(parsed1 && parsed2)) {
      return 1;
    }
    const length = Math.max(parsed1.release.length, parsed2.release.length);
    for (let i = 0; i < length; i += 1) {
      const part1 = parsed1.release[i];
      const part2 = parsed2.release[i];
      // shorter is bigger 2.1 > 2.1.1
      if (part1 === undefined) {
        return 1;
      }
      if (part2 === undefined) {
        return -1;
      }
      if (part1 !== part2) {
        return part1 - part2;
      }
    }
    if (parsed1.prerelease !== parsed2.prerelease) {
      // unstable is lower
      if (!parsed1.prerelease && parsed2.prerelease) {
        return 1;
      }
      if (parsed1.prerelease && !parsed2.prerelease) {
        return -1;
      }
      // alphabetic order: both are non-empty here, since an empty one is
      // handled above and two equal ones never enter this block
      return coerceString(parsed1.prerelease).localeCompare(
        coerceString(parsed2.prerelease),
      );
    }

    // equals
    const suffix1 = coerceString(parsed1.suffix);
    const suffix2 = coerceString(parsed2.suffix);
    const diffs = compareSuffixTokens(suffix1, suffix2);
    return diffs
      ? (diffs.find((diff) => diff !== 0) ?? 0)
      : suffix2.localeCompare(suffix1);
  }

  override isCompatible(version: string, current: string): boolean {
    const parsed1 = this._parse(version);
    const parsed2 = this._parse(current);
    if (
      !parsed1 ||
      !parsed2 ||
      parsed1.release.length !== parsed2.release.length
    ) {
      return false;
    }
    const suffix1 = coerceString(parsed1.suffix);
    const suffix2 = coerceString(parsed2.suffix);
    return !!compareSuffixTokens(suffix1, suffix2)?.every((diff) => diff >= 0);
  }

  classifyOsChange(
    version: string,
    current: string,
  ): 'release' | 'os' | 'both' {
    const parsed1 = this._parse(version);
    const parsed2 = this._parse(current);
    if (!parsed1 || !parsed2) {
      return 'release';
    }
    const suffixDiffs = compareSuffixTokens(
      coerceString(parsed1.suffix),
      coerceString(parsed2.suffix),
    );
    if (!suffixDiffs?.some((diff) => diff !== 0)) {
      return 'release';
    }
    const sameRelease =
      parsed1.prerelease === parsed2.prerelease &&
      parsed1.release.join('.') === parsed2.release.join('.');
    return sameRelease ? 'os' : 'both';
  }

  valueToVersion(value: string): string {
    // Remove any suffix after '-', e.g. '-alpine'
    return value ? value.split('-')[0] : value;
  }
}

export const api: VersioningApi = new DockerVersioningApi();

export default api;
