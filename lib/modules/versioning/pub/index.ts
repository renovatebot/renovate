import { isString } from '@sindresorhus/is';
import { major as getMajor, minor as getMinor } from 'semver';
import stable from 'semver-stable';
import { logger } from '../../../logger/index.ts';
import type { RangeStrategy } from '../../../types/versioning.ts';
import { regEx } from '../../../util/regex.ts';
import { api as npm } from '../npm/index.ts';
import type { NewValueConfig, VersioningApi } from '../types.ts';

export const id = 'pub';
export const displayName = 'Pub';
export const urls = [
  '[Dart - Package versioning](https://dart.dev/tools/pub/versioning)',
  '[Dart - Caret syntax](https://dart.dev/tools/pub/dependencies#caret-syntax)',
];
export const supportsRanges = true;
export const supportedRangeStrategies: RangeStrategy[] = ['bump', 'replace'];

// Patterns ported from Dart pub_semver (dart-lang/tools/pkgs/pub_semver/lib/src/patterns.dart).
const START_VERSION = regEx(
  /^(?:\d+)\.(?:\d+)\.(?:\d+)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?/,
);
const COMPLETE_VERSION = regEx(
  /^(?:\d+)\.(?:\d+)\.(?:\d+)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
);
const START_COMPARISON = regEx(/^[<>]=?/);

export function isVersion(input: string | undefined | null): boolean {
  return (
    isString(input) && COMPLETE_VERSION.test(input) && npm.isVersion(input)
  );
}

function isSingleVersion(input: string): boolean {
  return isVersion(input.trim());
}

/**
 * Parses a Dart pub_semver constraint (VersionConstraint.parse in pub_semver)
 * and translates it to an equivalent npm semver range, returning null for invalid syntax.
 */
function pub2npm(input: string): string | null {
  let text = input.trim();
  if (!text) {
    return null;
  }
  if (text === 'any') {
    return '*';
  }
  if (text.startsWith('^')) {
    const version = text.slice(1).trim();
    if (!isVersion(version)) {
      return null;
    }
    // In Dart pub_semver, Version.nextBreaking for 0.0.x increments minor to 0.1.0,
    // so ^0.0.x means >=0.0.x <0.1.0 rather than npm's >=0.0.x <0.0.(x+1).
    if (getMajor(version) === 0 && getMinor(version) === 0) {
      return `>=${version} <0.1.0`;
    }
    return `^${version}`;
  }

  const parts: string[] = [];
  while (text.length > 0) {
    const versionMatch = START_VERSION.exec(text);
    if (versionMatch) {
      const version = versionMatch[0];
      if (!isVersion(version)) {
        return null;
      }
      parts.push(version);
      text = text.slice(version.length).trimStart();
      continue;
    }

    const opMatch = START_COMPARISON.exec(text);
    if (!opMatch) {
      return null;
    }
    const op = opMatch[0];
    text = text.slice(op.length).trimStart();

    const boundMatch = START_VERSION.exec(text);
    if (!boundMatch) {
      return null;
    }
    const version = boundMatch[0];
    if (!isVersion(version)) {
      return null;
    }
    parts.push(`${op}${version}`);
    text = text.slice(version.length).trimStart();
  }

  return parts.join(' ');
}

export function isValid(input: string): boolean {
  const converted = pub2npm(input);
  return converted !== null && npm.isValid(converted);
}

function matches(version: string, range: string): boolean {
  if (!isVersion(version)) {
    return false;
  }
  const converted = pub2npm(range);
  return converted !== null && npm.matches(version, converted);
}

function getSatisfyingVersion(
  versions: string[],
  range: string,
): string | null {
  const converted = pub2npm(range);
  if (converted === null) {
    return null;
  }
  return npm.getSatisfyingVersion(versions, converted);
}

function minSatisfyingVersion(
  versions: string[],
  range: string,
): string | null {
  const converted = pub2npm(range);
  if (converted === null) {
    return null;
  }
  return npm.minSatisfyingVersion(versions, converted);
}

function isLessThanRange(version: string, range: string): boolean {
  if (!isVersion(version)) {
    return false;
  }
  const converted = pub2npm(range);
  return converted !== null && !!npm.isLessThanRange?.(version, converted);
}

function subset(subRange: string, superRange: string): boolean | undefined {
  const sub = pub2npm(subRange);
  const sup = pub2npm(superRange);
  if (sub === null || sup === null) {
    return undefined;
  }
  try {
    return npm.subset!(sub, sup);
  } catch (err) /* v8 ignore next -- defensive catch matching cargo/composer */ {
    logger.debug({ err }, 'pub.subset error');
    return false;
  }
}

function intersects(range1: string, range2: string): boolean {
  const r1 = pub2npm(range1);
  const r2 = pub2npm(range2);
  if (r1 === null || r2 === null) {
    return false;
  }
  try {
    return npm.intersects!(r1, r2);
  } catch (err) /* v8 ignore next -- defensive catch matching cargo/composer */ {
    logger.debug({ err }, 'pub.intersects error');
    return false;
  }
}

function getNewValue({
  currentValue,
  rangeStrategy,
  currentVersion,
  newVersion,
}: NewValueConfig): string | null {
  if (currentValue.trim() === 'any') {
    return currentValue;
  }
  if (!isValid(currentValue)) {
    return null;
  }
  const keepsSatisfyingRange =
    rangeStrategy === 'replace' || rangeStrategy === 'update-lockfile';
  if (keepsSatisfyingRange && matches(newVersion, currentValue)) {
    return currentValue;
  }
  return npm.getNewValue({
    currentValue,
    rangeStrategy,
    currentVersion,
    newVersion,
  });
}

function isBreaking(current: string, version: string): boolean {
  // The change may be breaking if either version is unstable
  if (!stable.is(version) || !stable.is(current)) {
    return true;
  }
  const currentMajor = getMajor(current);
  if (currentMajor === 0) {
    // Pre-1.0 releases break on minor or major bumps; 0.0.x patches are non-breaking
    return getMajor(version) !== 0 || getMinor(current) !== getMinor(version);
  }
  // Otherwise, only major updates are breaking
  return currentMajor !== getMajor(version);
}

export const api: VersioningApi = {
  ...npm,
  getNewValue,
  getSatisfyingVersion,
  intersects,
  isBreaking,
  isCompatible: isVersion,
  isLessThanRange,
  isSingleVersion,
  isValid,
  isVersion,
  matches,
  minSatisfyingVersion,
  subset,
};
export default api;
