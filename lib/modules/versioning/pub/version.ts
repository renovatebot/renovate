import { isBigint, isString } from '@sindresorhus/is';
import { regEx } from '../../../util/regex.ts';
import type { PubVersion, VersionPart } from './types.ts';

// Patterns and semantics ported from Dart pub_semver
// (https://github.com/dart-lang/tools/tree/main/pkgs/pub_semver/lib/src/version.dart).
export const START_VERSION = regEx(
  /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<pre>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+(?<build>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?/,
);
const COMPLETE_VERSION = regEx(
  /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<pre>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+(?<build>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/,
);
const DIGITS_ONLY = regEx(/^\d+$/);

function splitParts(text: string | undefined): VersionPart[] {
  if (!text) {
    return [];
  }
  return text
    .split('.')
    .map((part) => (DIGITS_ONLY.test(part) ? BigInt(part) : part));
}

export function parseVersion(
  input: string | undefined | null,
): PubVersion | null {
  if (!isString(input)) {
    return null;
  }
  const match = COMPLETE_VERSION.exec(input);
  if (!match?.groups) {
    return null;
  }
  const major = parseInt(match.groups.major, 10);
  const minor = parseInt(match.groups.minor, 10);
  const patch = parseInt(match.groups.patch, 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return {
    raw: input,
    major,
    minor,
    patch,
    preRelease: splitParts(match.groups.pre),
    build: splitParts(match.groups.build),
  };
}

function comparePartLists(a: VersionPart[], b: VersionPart[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const aPart = a[i];
    const bPart = b[i];
    if (aPart === bPart) {
      continue;
    }
    if (aPart === undefined) {
      return -1;
    }
    if (bPart === undefined) {
      return 1;
    }
    if (isBigint(aPart)) {
      if (isBigint(bPart)) {
        return aPart < bPart ? -1 : 1;
      }
      return -1;
    }
    if (isBigint(bPart)) {
      return 1;
    }
    return aPart < bPart ? -1 : 1;
  }
  return 0;
}

/**
 * Total order on Pub versions following `Version.compareTo` in `pub_semver`:
 * major, minor, patch, pre-release (pre-release < stable), then build metadata
 * (no build < any build, compared dot-part by dot-part).
 */
export function comparePubVersions(a: PubVersion, b: PubVersion): number {
  if (a.major !== b.major) {
    return a.major < b.major ? -1 : 1;
  }
  if (a.minor !== b.minor) {
    return a.minor < b.minor ? -1 : 1;
  }
  if (a.patch !== b.patch) {
    return a.patch < b.patch ? -1 : 1;
  }

  const aPre = a.preRelease.length > 0;
  const bPre = b.preRelease.length > 0;
  if (!aPre && bPre) {
    return 1;
  }
  if (aPre && !bPre) {
    return -1;
  }
  const preCmp = comparePartLists(a.preRelease, b.preRelease);
  if (preCmp !== 0) {
    return preCmp;
  }

  // In pub_semver, builds always come after no build string.
  const aBuild = a.build.length > 0;
  const bBuild = b.build.length > 0;
  if (!aBuild && bBuild) {
    return -1;
  }
  if (aBuild && !bBuild) {
    return 1;
  }
  return comparePartLists(a.build, b.build);
}

/**
 * `Version.prioritize` in `pub_semver`: prefers stable versions over
 * pre-releases, breaking ties by `comparePubVersions`.
 */
export function prioritizePubVersions(a: PubVersion, b: PubVersion): number {
  const aPre = a.preRelease.length > 0;
  const bPre = b.preRelease.length > 0;
  if (aPre && !bPre) {
    return -1;
  }
  if (!aPre && bPre) {
    return 1;
  }
  return comparePubVersions(a, b);
}

export function equalsWithoutPreRelease(a: PubVersion, b: PubVersion): boolean {
  return a.major === b.major && a.minor === b.minor && a.patch === b.patch;
}

export function firstPreRelease(v: PubVersion): PubVersion {
  return {
    raw: `${v.major}.${v.minor}.${v.patch}-0`,
    major: v.major,
    minor: v.minor,
    patch: v.patch,
    preRelease: [0n],
    build: [],
  };
}

export function nextBreaking(v: PubVersion): PubVersion {
  if (v.major === 0) {
    return {
      raw: `0.${v.minor + 1}.0`,
      major: 0,
      minor: v.minor + 1,
      patch: 0,
      preRelease: [],
      build: [],
    };
  }
  return {
    raw: `${v.major + 1}.0.0`,
    major: v.major + 1,
    minor: 0,
    patch: 0,
    preRelease: [],
    build: [],
  };
}
