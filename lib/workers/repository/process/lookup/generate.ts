import { isNonEmptyArray } from '@sindresorhus/is';
import { logger } from '../../../../logger/index.ts';
import type { Release } from '../../../../modules/datasource/index.ts';
import type { LookupUpdate } from '../../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../../modules/versioning/index.ts';
import { api as npmVersioning } from '../../../../modules/versioning/npm/index.ts';
import type { RangeStrategy } from '../../../../types/index.ts';
import { getElapsedDays } from '../../../../util/date.ts';
import { getMergeConfidenceLevel } from '../../../../util/merge-confidence/index.ts';
import { regEx } from '../../../../util/regex.ts';
import type { LookupUpdateConfig } from './types.ts';
import { classifyRelease } from './update-type.ts';

interface KnownVersion {
  version: string;
  isOlder: boolean;
  isReplaced: boolean;
}

interface BumpCandidate {
  value: string;
  olderCount: number;
}

function hasReliableSubset(versioningApi: VersioningApi): boolean {
  return (
    versioningApi.subset !== npmVersioning.subset ||
    versioningApi.matches === npmVersioning.matches
  );
}

function getSubset(
  versioningApi: VersioningApi,
  subRange: string,
  superRange: string,
): boolean | undefined {
  if (!hasReliableSubset(versioningApi)) {
    return undefined;
  }
  try {
    return versioningApi.subset?.(subRange, superRange);
  } catch (err) {
    logger.debug(
      { err, subRange, superRange },
      'Could not compare ranges for a vulnerability fix',
    );
    return undefined;
  }
}

function isPinnedValue(
  versioningApi: VersioningApi,
  value: string,
  newVersion: string,
): boolean {
  if (versioningApi.isSingleVersion(value)) {
    return true;
  }
  const pinnedValue = versioningApi.getPinnedValue?.(newVersion) ?? newVersion;
  return getSubset(versioningApi, value, pinnedValue) === true;
}

function removeRepeatedParts(
  parts: string[],
  adjacentOnly: boolean,
  cleanPart: (part: string) => string = (part) => part,
): string {
  let result = cleanPart(parts[0]);
  const seenParts = [result.trim()];
  for (let index = 1; index < parts.length; index += 2) {
    const part = cleanPart(parts[index + 1]);
    const trimmedPart = part.trim();
    const isRepeated = adjacentOnly
      ? seenParts.at(-1) === trimmedPart
      : seenParts.includes(trimmedPart);
    if (!isRepeated) {
      result += parts[index] + part;
    }
    seenParts.push(trimmedPart);
  }
  return result;
}

function joinOperatorWords(parts: string[]): string[] {
  const words = [parts[0]];
  for (let index = 1; index < parts.length; index += 2) {
    const lastIndex = words.length - 1;
    if (regEx(/^[<>=!~^]+$/).test(words[lastIndex])) {
      words[lastIndex] += parts[index] + parts[index + 1];
    } else {
      words.push(parts[index], parts[index + 1]);
    }
  }
  return words;
}

function removeRepeatedWords(clause: string): string {
  return removeRepeatedParts(
    joinOperatorWords(clause.split(regEx(/(?<separator>\s+)/))),
    true,
  );
}

export function removeRepeatedClauses(value: string): string {
  return removeRepeatedParts(
    value.split(regEx(/(?<separator>\s*\|\|\s*)/)),
    false,
    (alternative) =>
      removeRepeatedParts(
        alternative.split(regEx(/(?<separator>\s*,\s*)/)),
        false,
        removeRepeatedWords,
      ),
  );
}

function getLaterVersions(
  versioningApi: VersioningApi,
  version: string,
): string[] {
  const major = versioningApi.getMajor(version);
  if (major === null) {
    return [];
  }
  const minor = versioningApi.getMinor(version) ?? 0;
  const patch = versioningApi.getPatch(version) ?? 0;
  return [
    `${major + 1}.0.0`,
    `${major}.${minor + 1}.0`,
    `${major}.${minor}.${patch + 1}`,
  ];
}

function getKnownVersions(
  versioningApi: VersioningApi,
  replacedValue: string,
  newVersion: string,
  allVersions: Set<string>,
): KnownVersion[] {
  const knownVersions: KnownVersion[] = [];
  let highestVersion = newVersion;
  for (const version of allVersions) {
    const isOlder = versioningApi.isGreaterThan(newVersion, version);
    if (!isOlder && versioningApi.isGreaterThan(version, highestVersion)) {
      highestVersion = version;
    }
    knownVersions.push({
      version,
      isOlder,
      isReplaced: versioningApi.matches(version, replacedValue),
    });
  }
  const probeVersions = new Set([
    ...getLaterVersions(versioningApi, newVersion),
    ...getLaterVersions(versioningApi, highestVersion),
  ]);
  for (const version of probeVersions) {
    if (
      !allVersions.has(version) &&
      versioningApi.isVersion(version) &&
      versioningApi.isGreaterThan(version, newVersion)
    ) {
      knownVersions.push({
        version,
        isOlder: false,
        isReplaced: versioningApi.matches(version, replacedValue),
      });
    }
  }
  return knownVersions;
}

function getVersionsToCompare(
  versioningApi: VersioningApi,
  newVersion: string,
  knownVersions: KnownVersion[],
  allVersions: Set<string>,
): string[] {
  if (knownVersions.length > 0) {
    return [...knownVersions.map(({ version }) => version), newVersion];
  }
  return [
    ...allVersions,
    newVersion,
    ...getLaterVersions(versioningApi, newVersion),
  ].filter((version) => versioningApi.isVersion(version));
}

function getValueWithoutRepeats(
  versioningApi: VersioningApi,
  value: string,
  newVersion: string,
  knownVersions: KnownVersion[],
  allVersions: Set<string>,
): string {
  const shortenedValue = removeRepeatedClauses(value);
  if (shortenedValue === value || !versioningApi.isValid(shortenedValue)) {
    return value;
  }
  const versions = getVersionsToCompare(
    versioningApi,
    newVersion,
    knownVersions,
    allVersions,
  );
  const allowsSameVersions = versions.every(
    (version) =>
      versioningApi.matches(version, shortenedValue) ===
      versioningApi.matches(version, value),
  );
  return allowsSameVersions ? shortenedValue : value;
}

function countAllowedOlderVersions(
  versioningApi: VersioningApi,
  bumpedValue: string,
  knownVersions: KnownVersion[],
): number | null {
  let excludesOlderVersion = false;
  let olderCount = 0;
  for (const { version, isOlder, isReplaced } of knownVersions) {
    const isBumped = versioningApi.matches(version, bumpedValue);
    if (isBumped && !isReplaced) {
      return null;
    }
    if (isReplaced && !isBumped) {
      if (!isOlder) {
        return null;
      }
      excludesOlderVersion = true;
    }
    if (isBumped && isOlder) {
      olderCount += 1;
    }
  }
  return excludesOlderVersion ? olderCount : null;
}

function getAllowedOlderCount(
  versioningApi: VersioningApi,
  bumpedValue: string,
  replacedValue: string | undefined,
  newVersion: string,
  knownVersions: KnownVersion[],
): number | null {
  if (
    !versioningApi.isValid(bumpedValue) ||
    !versioningApi.matches(newVersion, bumpedValue)
  ) {
    return null;
  }
  const isBumpedPinned = isPinnedValue(versioningApi, bumpedValue, newVersion);
  if (!replacedValue) {
    return isBumpedPinned ? null : 0;
  }
  if (getSubset(versioningApi, bumpedValue, replacedValue) === false) {
    return null;
  }
  if (
    isBumpedPinned &&
    !isPinnedValue(versioningApi, replacedValue, newVersion)
  ) {
    return null;
  }
  return countAllowedOlderVersions(versioningApi, bumpedValue, knownVersions);
}

function getBumpCandidate(
  versioningApi: VersioningApi,
  candidate: 'replaced' | 'current',
  rangeToBump: string,
  replacedValue: string | undefined,
  knownVersions: KnownVersion[],
  olderCounts: Map<string, number | null>,
  currentVersion: string,
  newVersion: string,
  allVersions: Set<string>,
): BumpCandidate | null {
  try {
    const newValue = versioningApi.getNewValue({
      currentValue: rangeToBump,
      rangeStrategy: 'bump',
      currentVersion,
      newVersion,
      allVersions,
    });
    if (!newValue) {
      return null;
    }
    const bumpedValue = getValueWithoutRepeats(
      versioningApi,
      newValue,
      newVersion,
      knownVersions,
      allVersions,
    );
    let olderCount = olderCounts.get(bumpedValue);
    if (olderCount === undefined) {
      olderCount = getAllowedOlderCount(
        versioningApi,
        bumpedValue,
        replacedValue,
        newVersion,
        knownVersions,
      );
      olderCounts.set(bumpedValue, olderCount);
    }
    return olderCount === null ? null : { value: bumpedValue, olderCount };
  } catch (err) {
    logger.debug(
      {
        err,
        candidate,
        rangeToBump,
        replacedValue,
        currentVersion,
        newVersion,
      },
      'Could not bump the range for a vulnerability fix',
    );
    return null;
  }
}

function getBumpedValue(
  versioningApi: VersioningApi,
  currentValue: string,
  replacedValue: string | undefined,
  currentVersion: string,
  newVersion: string,
  allVersions: Set<string>,
): string | null {
  let knownVersions: KnownVersion[] = [];
  try {
    if (versioningApi.matches(newVersion, currentValue)) {
      return null;
    }
    if (replacedValue) {
      knownVersions = getKnownVersions(
        versioningApi,
        replacedValue,
        newVersion,
        allVersions,
      );
    }
  } catch (err) {
    logger.debug(
      { err, currentValue, replacedValue, currentVersion, newVersion },
      'Could not bump the range for a vulnerability fix',
    );
    return null;
  }
  const olderCounts = new Map<string, number | null>();
  const candidates: (BumpCandidate | null)[] = [];
  if (replacedValue) {
    candidates.push(
      getBumpCandidate(
        versioningApi,
        'replaced',
        replacedValue,
        replacedValue,
        knownVersions,
        olderCounts,
        currentVersion,
        newVersion,
        allVersions,
      ),
    );
  }
  candidates.push(
    getBumpCandidate(
      versioningApi,
      'current',
      currentValue,
      replacedValue,
      knownVersions,
      olderCounts,
      currentVersion,
      newVersion,
      allVersions,
    ),
  );
  let bestValue: string | null = null;
  let bestCount = Infinity;
  for (const candidate of candidates) {
    if (candidate && candidate.olderCount < bestCount) {
      bestValue = candidate.value;
      bestCount = candidate.olderCount;
    }
  }
  return bestValue;
}

export async function generateUpdate(
  config: LookupUpdateConfig,
  currentValue: string | undefined,
  versioningApi: VersioningApi,
  rangeStrategy: RangeStrategy,
  currentVersion: string,
  bucket: string,
  release: Release,
  allVersions: Set<string>,
): Promise<LookupUpdate> {
  const newVersion = release.version;
  const update: LookupUpdate = {
    bucket,
    newVersion,
    newValue: null!,
    hasAttestation: release.attestation,
  };

  if (release.checksumUrl !== undefined) {
    update.checksumUrl = release.checksumUrl;
  }
  if (release.downloadUrl !== undefined) {
    update.downloadUrl = release.downloadUrl;
  }
  if (release.newDigest !== undefined) {
    update.newDigest = release.newDigest;
  }
  if (release.releaseTimestamp) {
    update.releaseTimestamp = release.releaseTimestamp;
    update.newVersionAgeInDays = getElapsedDays(release.releaseTimestamp);
  }
  if (release.registryUrl !== undefined) {
    /**
     * This means:
     *  - registry strategy is set to merge
     *  - releases were fetched from multiple registry urls
     */
    update.registryUrl = release.registryUrl;
  }

  if (currentValue) {
    try {
      if (config.isLockfileOnly) {
        update.newValue = currentValue;
      } else {
        update.newValue = versioningApi.getNewValue({
          currentValue,
          rangeStrategy,
          currentVersion,
          newVersion,
          allVersions,
        })!;
        if (
          config.isVulnerabilityAlert &&
          rangeStrategy === 'update-lockfile'
        ) {
          const bumpedValue = getBumpedValue(
            versioningApi,
            currentValue,
            update.newValue,
            currentVersion,
            newVersion,
            allVersions,
          );
          if (bumpedValue) {
            update.newValue = bumpedValue;
          }
        }
      }
    } catch (err) {
      logger.warn(
        { err, currentValue, rangeStrategy, currentVersion, newVersion },
        'getNewValue error',
      );
      update.newValue = currentValue;
    }
  } else {
    update.newValue = currentValue;
  }
  update.newMajor = versioningApi.getMajor(newVersion)!;
  update.newMinor = versioningApi.getMinor(newVersion)!;
  update.newPatch = versioningApi.getPatch(newVersion)!;
  if (!update.updateType && !currentVersion) {
    logger.debug({ update }, 'Update has no currentVersion');
    update.newValue = currentValue!;
    return update;
  }
  update.updateType =
    update.updateType ??
    classifyRelease(versioningApi, currentVersion, newVersion);
  if (versioningApi.isBreaking) {
    // This versioning scheme has breaking awareness
    update.isBreaking = versioningApi.isBreaking(currentVersion, newVersion);
  } else {
    // This versioning scheme does not have breaking awareness - assume only major updates are breaking
    // Updates from, or to, unstable releases should be treated as breaking too.
    // But we should not add that as default behavior until we stop treating non-LTS versions as unstable first
    update.isBreaking = update.updateType === 'major';
  }
  const { datasource, packageName, packageRules } = config;
  if (packageRules?.some((pr) => isNonEmptyArray(pr.matchConfidence))) {
    update.mergeConfidenceLevel = await getMergeConfidenceLevel(
      datasource,
      packageName,
      currentVersion,
      newVersion,
      update.updateType,
    );
  }
  if (!versioningApi.isVersion(update.newValue)) {
    update.isRange = true;
  }
  const isLockfileStrategy =
    config.isLockfileOnly === true || rangeStrategy === 'update-lockfile';
  if (isLockfileStrategy && currentValue === update.newValue) {
    update.isLockfileUpdate = true;
  }
  if (
    rangeStrategy === 'bump' &&
    // TODO #22198
    versioningApi.matches(newVersion, currentValue!)
  ) {
    update.isBump = true;
  }
  return update;
}
