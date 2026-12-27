import semver from 'semver';
import { regEx } from '../../../util/regex.ts';
import type { NewValueConfig } from '../types.ts';

const fromParam = regEx(/^\s*from\s*:\s*"(?<version>[^"]+)"\s*$/);
const fromRange = regEx(/^\s*"(?<version>[^"]+)"\s*\.\.\.\s*$/);
const binaryRange = regEx(
  /^\s*"(?<currentVersion>[^"]+)"\s*(?<op>\.\.[.<])\s*"(?<newVersion>[^"]+)"\s*$/,
);
const toRange = regEx(/^\s*(?<op>\.\.[.<])\s*"(?<newVersion>[^"]+)"\s*$/);
const vPrefix = regEx(/^v(?<major>[0-9]+)/);

function toSemverRange(range: string): string | null {
  const fromParamMatch = fromParam.exec(range);
  if (fromParamMatch) {
    const { version } = fromParamMatch.groups!;
    if (semver.valid(version)) {
      const nextMajor = `${semver.major(version) + 1}.0.0`;
      return `>=${version} <${nextMajor}`;
    }
    return null;
  }

  const fromRangeMatch = fromRange.exec(range);
  if (fromRangeMatch) {
    const { version } = fromRangeMatch.groups!;
    if (semver.valid(version)) {
      return `>=${version}`;
    }
    return null;
  }

  const binaryRangeMatch = binaryRange.exec(range);
  if (binaryRangeMatch) {
    const { currentVersion, op, newVersion } = binaryRangeMatch.groups!;
    if (semver.valid(currentVersion) && semver.valid(newVersion)) {
      return op === '..<'
        ? `>=${currentVersion} <${newVersion}`
        : `>=${currentVersion} <=${newVersion}`;
    }
    return null;
  }

  const toRangeMatch = toRange.exec(range);
  if (toRangeMatch) {
    const { op, newVersion } = toRangeMatch.groups!;
    if (semver.valid(newVersion)) {
      return op === '..<' ? `<${newVersion}` : `<=${newVersion}`;
    }
  }
  return null;
}

// Lowest exclusive upper bound above `version`, keeping the precision of
// `cap`: `2.0.0` -> next major, `1.5.0` -> next minor, `1.0.1` -> next patch.
function raiseExclusiveCap(cap: string, version: string): string {
  if (semver.minor(cap) === 0 && semver.patch(cap) === 0) {
    return `${semver.major(version) + 1}.0.0`;
  }
  if (semver.patch(cap) === 0) {
    return `${semver.major(version)}.${semver.minor(version) + 1}.0`;
  }
  return `${semver.major(version)}.${semver.minor(version)}.${semver.patch(version) + 1}`;
}

// Replace the lower (first) or upper (last) quoted bound, keeping the rest of
// the value as written. `String.replace` would hit the lower bound when both
// bounds are equal.
function replaceBound(
  value: string,
  bound: 'lower' | 'upper',
  version: string,
): string {
  const start =
    bound === 'lower'
      ? value.indexOf('"')
      : value.lastIndexOf('"', value.lastIndexOf('"') - 1);
  const end = value.indexOf('"', start + 1);
  return `${value.slice(0, start + 1)}${version}${value.slice(end)}`;
}

function getNewValue({
  currentValue,
  rangeStrategy,
  newVersion,
}: NewValueConfig): string {
  // Remove the v prefix if it exists
  const cleanNewVersion = newVersion.replace(vPrefix, '$<major>');

  if (fromParam.test(currentValue)) {
    return currentValue.replace(regEx(/".*?"/), `"${cleanNewVersion}"`);
  }

  const fromRangeMatch = fromRange.exec(currentValue);
  if (fromRangeMatch) {
    const { version } = fromRangeMatch.groups!;
    return currentValue.replace(version, cleanNewVersion);
  }

  const binaryRangeMatch = binaryRange.exec(currentValue);
  const rangeMatch = binaryRangeMatch ?? toRange.exec(currentValue);
  // toSemverRange is null when a bound is not a valid version
  const semverRange = toSemverRange(currentValue);
  if (rangeMatch && semverRange) {
    const { op, newVersion: upperBound } = rangeMatch.groups!;
    const isInRange = semver.satisfies(cleanNewVersion, semverRange);

    if (isInRange) {
      // `bump` moves the lower bound and keeps the cap; a `..<"x"` / `..."x"`
      // range has no lower bound to move. Other strategies keep the range.
      // Moving the lower bound of a `...` range to its cap would pin the
      // dependency, so that range is kept as well.
      const pinsClosedRange =
        op === '...' && semver.eq(cleanNewVersion, upperBound);
      return binaryRangeMatch && rangeStrategy === 'bump' && !pinsClosedRange
        ? replaceBound(currentValue, 'lower', cleanNewVersion)
        : currentValue;
    }

    // Outside the range: raise the cap so that the new version is included.
    // `..<` excludes its cap, so it must go above. For `..<`, `bump` also moves
    // the lower bound; for `...` that would pin the dependency, so it is kept.
    const newUpperBound =
      op === '..<'
        ? raiseExclusiveCap(upperBound, cleanNewVersion)
        : cleanNewVersion;
    const newValue = replaceBound(currentValue, 'upper', newUpperBound);
    return binaryRangeMatch && op === '..<' && rangeStrategy === 'bump'
      ? replaceBound(newValue, 'lower', cleanNewVersion)
      : newValue;
  }

  return cleanNewVersion;
}

export { getNewValue, toSemverRange };
