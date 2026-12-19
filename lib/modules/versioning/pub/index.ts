import { isString } from '@sindresorhus/is';
import type { RangeStrategy } from '../../../types/versioning.ts';
import type { VersioningApi } from '../types.ts';
import {
  allowsHigher,
  allowsLower,
  getNewValue,
  parseConstraint,
  rangeAllows,
  strictlyLower,
} from './range.ts';
import type { PubVersion } from './types.ts';
import {
  comparePubVersions,
  parseVersion,
  prioritizePubVersions,
} from './version.ts';

export const id = 'pub';
export const displayName = 'Pub';
export const urls = [
  '[Dart - Package versioning](https://dart.dev/tools/pub/versioning)',
  '[Dart - Caret syntax](https://dart.dev/tools/pub/dependencies#caret-syntax)',
  '[Dart pub_semver](https://pub.dev/packages/pub_semver)',
];
export const supportsRanges = true;
export const supportedRangeStrategies: RangeStrategy[] = [
  'bump',
  'widen',
  'replace',
];

export function isVersion(input: string | undefined | null): boolean {
  return parseVersion(input) !== null;
}

function isSingleVersion(input: string): boolean {
  return isString(input) && isVersion(input.trim());
}

function isStable(version: string): boolean {
  return parseVersion(version)?.preRelease.length === 0;
}

function getMajor(version: string): number | null {
  return parseVersion(version)?.major ?? null;
}

function getMinor(version: string): number | null {
  return parseVersion(version)?.minor ?? null;
}

function getPatch(version: string): number | null {
  return parseVersion(version)?.patch ?? null;
}

function sortVersions(version: string, other: string): number {
  const a = parseVersion(version);
  const b = parseVersion(other);
  if (!a || !b) {
    return 0;
  }
  return comparePubVersions(a, b);
}

function equals(version: string, other: string): boolean {
  const a = parseVersion(version);
  const b = parseVersion(other);
  return a !== null && b !== null && comparePubVersions(a, b) === 0;
}

function isGreaterThan(version: string, other: string): boolean {
  const a = parseVersion(version);
  const b = parseVersion(other);
  return a !== null && b !== null && comparePubVersions(a, b) > 0;
}

export function isValid(input: string): boolean {
  return parseConstraint(input) !== null;
}

function matches(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  const constraint = parseConstraint(range);
  if (!parsedVersion || !constraint || constraint.kind === 'empty') {
    return false;
  }
  return rangeAllows(constraint, parsedVersion);
}

function getSatisfyingVersion(
  versions: string[],
  range: string,
): string | null {
  const constraint = parseConstraint(range);
  if (!constraint || constraint.kind === 'empty') {
    return null;
  }
  let best: PubVersion | null = null;
  for (const candidate of versions) {
    const parsed = parseVersion(candidate);
    if (!parsed || !rangeAllows(constraint, parsed)) {
      continue;
    }
    if (best === null || prioritizePubVersions(parsed, best) > 0) {
      best = parsed;
    }
  }
  return best?.raw ?? null;
}

function minSatisfyingVersion(
  versions: string[],
  range: string,
): string | null {
  const constraint = parseConstraint(range);
  if (!constraint || constraint.kind === 'empty') {
    return null;
  }
  const matching: PubVersion[] = [];
  for (const candidate of versions) {
    const parsed = parseVersion(candidate);
    if (parsed && rangeAllows(constraint, parsed)) {
      matching.push(parsed);
    }
  }
  if (matching.length === 0) {
    return null;
  }
  const stableMatching = constraint.hasPreReleaseBound
    ? []
    : matching.filter((v) => v.preRelease.length === 0);
  const pool = stableMatching.length > 0 ? stableMatching : matching;
  let lowest = pool[0];
  for (let i = 1; i < pool.length; i += 1) {
    if (comparePubVersions(pool[i], lowest) < 0) {
      lowest = pool[i];
    }
  }
  return lowest.raw;
}

function isLessThanRange(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  const constraint = parseConstraint(range);
  if (
    !parsedVersion ||
    !constraint ||
    constraint.kind === 'empty' ||
    constraint.min === null
  ) {
    return false;
  }
  const cmp = comparePubVersions(parsedVersion, constraint.min);
  if (cmp !== 0) {
    return cmp < 0;
  }
  return !constraint.includeMin;
}

function subset(subRange: string, superRange: string): boolean | undefined {
  const sub = parseConstraint(subRange);
  const sup = parseConstraint(superRange);
  if (!sub || !sup) {
    return undefined;
  }
  if (sub.kind === 'empty') {
    return true;
  }
  if (sup.kind === 'empty') {
    return false;
  }
  return !allowsLower(sub, sup) && !allowsHigher(sub, sup);
}

function intersects(range1: string, range2: string): boolean {
  const r1 = parseConstraint(range1);
  const r2 = parseConstraint(range2);
  if (!r1 || !r2 || r1.kind === 'empty' || r2.kind === 'empty') {
    return false;
  }
  return !strictlyLower(r1, r2) && !strictlyLower(r2, r1);
}

function isBreaking(current: string, version: string): boolean {
  const cur = parseVersion(current);
  const next = parseVersion(version);
  if (
    !cur ||
    !next ||
    cur.preRelease.length > 0 ||
    next.preRelease.length > 0
  ) {
    return true;
  }
  if (cur.major === 0) {
    // Pre-1.0 releases break on minor or major bumps; 0.0.x patches are non-breaking
    return next.major !== 0 || cur.minor !== next.minor;
  }
  // Otherwise, only major updates are breaking
  return cur.major !== next.major;
}

export const api: VersioningApi = {
  equals,
  getMajor,
  getMinor,
  getNewValue,
  getPatch,
  getSatisfyingVersion,
  intersects,
  isBreaking,
  isCompatible: isVersion,
  isGreaterThan,
  isLessThanRange,
  isSingleVersion,
  isStable,
  isValid,
  isVersion,
  matches,
  minSatisfyingVersion,
  sortVersions,
  subset,
};
export default api;
