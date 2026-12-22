import { isNonEmptyArray } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import { logger } from '../../../../logger/index.ts';
import type { Release } from '../../../../modules/datasource/index.ts';
import type { LookupUpdate } from '../../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../../modules/versioning/index.ts';
import type { RangeStrategy } from '../../../../types/index.ts';
import { getElapsedDays } from '../../../../util/date.ts';
import { getMergeConfidenceLevel } from '../../../../util/merge-confidence/index.ts';
import type { LookupUpdateConfig } from './types.ts';
import { classifyRelease } from './update-type.ts';

/**
 * Whether `releaseTimestamp` is after `from` and not after `to`.
 * Missing timestamps don't restrict the result.
 */
function isPublishedBetween(
  releaseTimestamp: string | null | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
): boolean {
  if (!releaseTimestamp) {
    return true;
  }
  const published = DateTime.fromISO(releaseTimestamp);
  const isAfterFrom = !from || published > DateTime.fromISO(from);
  const isNotAfterTo = !to || published <= DateTime.fromISO(to);
  return isAfterFrom && isNotAfterTo;
}

/**
 * Whether any release after `currentVersion`, up to and including
 * `newRelease`, is marked by the datasource as a security release.
 *
 * When timestamps are available, a security release before `newRelease` must
 * also be published after the current version and not after the new release.
 * This skips security releases of other release lines, e.g. for a major update.
 */
export function hasSecurityRelease(
  versioningApi: VersioningApi,
  releases: Release[],
  currentVersion: string,
  currentVersionTimestamp: string | null | undefined,
  newRelease: Release,
): boolean {
  if (
    newRelease.isSecurityRelease &&
    versioningApi.isGreaterThan(newRelease.version, currentVersion)
  ) {
    return true;
  }

  return releases.some(
    ({ isSecurityRelease, version, releaseTimestamp }) =>
      isSecurityRelease === true &&
      versioningApi.isVersion(version) &&
      versioningApi.isGreaterThan(version, currentVersion) &&
      !versioningApi.isGreaterThan(version, newRelease.version) &&
      isPublishedBetween(
        releaseTimestamp,
        currentVersionTimestamp,
        newRelease.releaseTimestamp,
      ),
  );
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
