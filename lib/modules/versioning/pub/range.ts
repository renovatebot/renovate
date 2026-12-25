import { isString } from '@sindresorhus/is';
import { regEx } from '../../../util/regex.ts';
import type { NewValueConfig } from '../types.ts';
import type { PubConstraint, PubVersion, RangeConstraint } from './types.ts';
import {
  START_VERSION,
  comparePubVersions,
  equalsWithoutPreRelease,
  firstPreRelease,
  nextBreaking,
  parseVersion,
} from './version.ts';

const START_COMPARISON = regEx(/^[<>]=?/);

type ComparisonOp = '' | '<' | '<=' | '>' | '>=';

interface ComparatorToken {
  op: ComparisonOp;
  spaceAfterOp: string;
  version: string;
  raw: string;
}

function parseComparatorTokens(input: string): ComparatorToken[] | null {
  let text = input.trim();
  const tokens: ComparatorToken[] = [];
  while (text.length > 0) {
    const versionMatch = START_VERSION.exec(text);
    if (versionMatch) {
      const version = versionMatch[0];
      tokens.push({ op: '', spaceAfterOp: '', version, raw: version });
      text = text.slice(version.length).trimStart();
      continue;
    }

    const opMatch = START_COMPARISON.exec(text);
    if (!opMatch) {
      return null;
    }
    const op = opMatch[0] as ComparisonOp;
    const afterOp = text.slice(op.length);
    const trimmedAfterOp = afterOp.trimStart();
    const spaceAfterOp = afterOp.slice(
      0,
      afterOp.length - trimmedAfterOp.length,
    );

    const boundMatch = START_VERSION.exec(trimmedAfterOp);
    if (!boundMatch) {
      return null;
    }
    const version = boundMatch[0];
    tokens.push({
      op,
      spaceAfterOp,
      version,
      raw: `${op}${spaceAfterOp}${version}`,
    });
    text = trimmedAfterOp.slice(version.length).trimStart();
  }
  return tokens;
}

export function parseConstraint(input: string): PubConstraint | null {
  if (!isString(input)) {
    return null;
  }
  const text = input.trim();
  if (!text) {
    return null;
  }
  if (text === 'any') {
    return {
      kind: 'range',
      min: null,
      max: null,
      includeMin: false,
      includeMax: false,
      hasPreReleaseBound: false,
    };
  }
  if (text.startsWith('^')) {
    const version = parseVersion(text.slice(1).trim());
    if (!version) {
      return null;
    }
    return {
      kind: 'range',
      min: version,
      max: firstPreRelease(nextBreaking(version)),
      includeMin: true,
      includeMax: false,
      hasPreReleaseBound: version.preRelease.length > 0,
    };
  }

  const tokens = parseComparatorTokens(text);
  if (!tokens) {
    return null;
  }

  let min: PubVersion | null = null;
  let includeMin = false;
  let max: PubVersion | null = null;
  let includeMax = false;
  let hasPreReleaseBound = false;

  for (const token of tokens) {
    const version = parseVersion(token.version);
    if (!version) {
      return null;
    }
    if (version.preRelease.length > 0) {
      hasPreReleaseBound = true;
    }

    if (token.op === '' || token.op === '>=' || token.op === '>') {
      const boundIncludeMin = token.op !== '>';
      if (min === null || comparePubVersions(version, min) > 0) {
        min = version;
        includeMin = boundIncludeMin;
      } else if (comparePubVersions(version, min) === 0 && !boundIncludeMin) {
        includeMin = false;
      }
    }

    if (token.op === '' || token.op === '<=' || token.op === '<') {
      const boundIncludeMax = token.op !== '<';
      if (max === null || comparePubVersions(version, max) < 0) {
        max = version;
        includeMax = boundIncludeMax;
      } else if (comparePubVersions(version, max) === 0 && !boundIncludeMax) {
        includeMax = false;
      }
    }
  }

  if (min !== null && max !== null) {
    const cmp = comparePubVersions(min, max);
    const excludesBoundary = !includeMin || !includeMax;
    if (cmp > 0) {
      return { kind: 'empty' };
    }
    if (cmp === 0 && excludesBoundary) {
      return { kind: 'empty' };
    }
  }

  // Match VersionRange constructor in pub_semver: an exclusive upper bound
  // without a pre-release or build excludes pre-releases of that version unless
  // min is already a pre-release of the same major.minor.patch.
  if (!includeMax && max !== null) {
    const isPlainMax = max.preRelease.length === 0 && max.build.length === 0;
    const minIsPreReleaseOfMax =
      min !== null &&
      min.preRelease.length > 0 &&
      equalsWithoutPreRelease(min, max);
    if (isPlainMax && !minIsPreReleaseOfMax) {
      max = firstPreRelease(max);
    }
  }

  return {
    kind: 'range',
    min,
    max,
    includeMin,
    includeMax,
    hasPreReleaseBound,
  };
}

export function rangeAllows(
  range: RangeConstraint,
  version: PubVersion,
): boolean {
  if (range.min !== null) {
    const cmp = comparePubVersions(version, range.min);
    if (cmp < 0) {
      return false;
    }
    if (!range.includeMin && cmp === 0) {
      return false;
    }
  }
  if (range.max !== null) {
    const cmp = comparePubVersions(version, range.max);
    if (cmp > 0) {
      return false;
    }
    if (!range.includeMax && cmp === 0) {
      return false;
    }
  }
  return true;
}

export function allowsLower(a: RangeConstraint, b: RangeConstraint): boolean {
  if (a.min === null) {
    return b.min !== null;
  }
  if (b.min === null) {
    return false;
  }
  const cmp = comparePubVersions(a.min, b.min);
  if (cmp !== 0) {
    return cmp < 0;
  }
  return a.includeMin && !b.includeMin;
}

export function allowsHigher(a: RangeConstraint, b: RangeConstraint): boolean {
  if (a.max === null) {
    return b.max !== null;
  }
  if (b.max === null) {
    return false;
  }
  const cmp = comparePubVersions(a.max, b.max);
  if (cmp !== 0) {
    return cmp > 0;
  }
  return a.includeMax && !b.includeMax;
}

export function strictlyLower(a: RangeConstraint, b: RangeConstraint): boolean {
  if (a.max === null || b.min === null) {
    return false;
  }
  const cmp = comparePubVersions(a.max, b.min);
  if (cmp !== 0) {
    return cmp < 0;
  }
  return !a.includeMax || !b.includeMin;
}

function matchesSingleComparator(version: PubVersion, raw: string): boolean {
  return rangeAllows(parseConstraint(raw) as RangeConstraint, version);
}

function bumpExclusiveUpperBound(
  boundVersion: PubVersion,
  newVer: PubVersion,
): string {
  if (boundVersion.minor === 0 && boundVersion.patch === 0) {
    return `${newVer.major + 1}.0.0`;
  }
  if (boundVersion.patch === 0) {
    return `${newVer.major}.${newVer.minor + 1}.0`;
  }
  return `${newVer.major}.${newVer.minor}.${newVer.patch + 1}`;
}

export function getNewValue({
  currentValue,
  rangeStrategy,
  currentVersion,
  newVersion,
}: NewValueConfig): string | null {
  const nextVer = parseVersion(newVersion);
  const currentConstraint = parseConstraint(currentValue);
  if (!nextVer || !currentConstraint) {
    return null;
  }

  const trimmed = currentValue.trim();
  if (trimmed === 'any') {
    return currentValue;
  }
  if (parseVersion(trimmed) !== null) {
    return newVersion;
  }

  const keepsSatisfyingRange =
    rangeStrategy === 'replace' ||
    rangeStrategy === 'widen' ||
    rangeStrategy === 'update-lockfile';
  if (
    keepsSatisfyingRange &&
    currentConstraint.kind === 'range' &&
    rangeAllows(currentConstraint, nextVer)
  ) {
    return currentValue;
  }

  if (trimmed.startsWith('^')) {
    const afterCaret = trimmed.slice(1);
    const spaceAfterCaret = afterCaret.slice(
      0,
      afterCaret.length - afterCaret.trimStart().length,
    );
    const prefix = `^${spaceAfterCaret}`;
    if (rangeStrategy === 'widen') {
      // Pub has no OR operator, so widen decomposes caret bounds into >=min <max.
      const baseVer = parseVersion(afterCaret.trim())!;
      if (comparePubVersions(nextVer, baseVer) < 0) {
        return `>=${newVersion} <${nextBreaking(baseVer).raw}`;
      }
      return `>=${baseVer.raw} <${nextBreaking(nextVer).raw}`;
    }
    if (rangeStrategy === 'bump') {
      return `${prefix}${newVersion}`;
    }
    const curVer = currentVersion ? parseVersion(currentVersion) : null;
    if (nextVer.preRelease.length > 0 || !curVer) {
      return `${prefix}${newVersion}`;
    }
    if (nextVer.major > 0 && nextVer.major > curVer.major) {
      return `${prefix}${nextVer.major}.0.0`;
    }
    if (nextVer.major === 0 && nextVer.minor > curVer.minor) {
      return `${prefix}0.${nextVer.minor}.0`;
    }
    return `${prefix}${newVersion}`;
  }

  const tokens = parseComparatorTokens(trimmed)!;
  return tokens
    .map((token) => {
      if (token.op === '') {
        return newVersion;
      }
      if (token.op === '>=') {
        if (
          rangeStrategy === 'bump' ||
          !matchesSingleComparator(nextVer, token.raw)
        ) {
          return `>=${token.spaceAfterOp}${newVersion}`;
        }
        return token.raw;
      }
      if (token.op === '>') {
        return matchesSingleComparator(nextVer, token.raw)
          ? token.raw
          : `>=${token.spaceAfterOp}${newVersion}`;
      }
      if (token.op === '<=') {
        return matchesSingleComparator(nextVer, token.raw)
          ? token.raw
          : `<=${token.spaceAfterOp}${newVersion}`;
      }
      if (matchesSingleComparator(nextVer, token.raw)) {
        return token.raw;
      }
      const boundVer = parseVersion(token.version)!;
      return `<${token.spaceAfterOp}${bumpExclusiveUpperBound(boundVer, nextVer)}`;
    })
    .join(' ');
}
