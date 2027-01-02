import { mergeChildConfig } from '../../../../config/index.ts';
import type {
  MinimumReleaseAgeBehaviour,
  UpdateType,
} from '../../../../config/types.ts';
import { logger } from '../../../../logger/index.ts';
import type { Release } from '../../../../modules/datasource/index.ts';
import { postprocessRelease } from '../../../../modules/datasource/postprocess-release.ts';
import type { VersioningApi } from '../../../../modules/versioning/index.ts';
import {
  getMergeConfidenceLevel,
  isActiveConfidenceLevel,
  satisfiesConfidenceLevel,
} from '../../../../util/merge-confidence/index.ts';
import type { MergeConfidence } from '../../../../util/merge-confidence/types.ts';
import { checkMinimumReleaseAge } from '../../../../util/minimum-release-age.ts';
import { applyPackageRules } from '../../../../util/package-rules/index.ts';
import type { LookupUpdateConfig, UpdateResult } from './types.ts';
import { classifyRelease } from './update-type.ts';

export interface InternalChecksResult {
  release?: Release;
  pendingChecks: boolean;
  pendingReleases: Release[];
  /** The effective `minimumReleaseAge` that holds `release`, when it's pending for its age. */
  minimumReleaseAgeMs?: number;
}

/** Given an UpdateType, should `minimumReleaseAge` apply to it? **/
export function isMinimumReleaseAgeApplicable(
  updateType: UpdateType | undefined,
): boolean {
  return (
    // Possible, but not wanted, as this is intentionally rolling back to a previous (generally older) release to unblock the build
    updateType !== 'rollback' &&
    // Not yet supported: TODO #40288
    updateType !== 'pin' &&
    // Not yet supported: TODO #39400
    updateType !== 'replacement' &&
    // Not possible, as we delegate to the package manager to perform the required changes to update package(s).
    updateType !== 'lockFileMaintenance' &&
    // Not supported
    updateType !== 'bump' &&
    // Not supported
    updateType !== 'lockfileUpdate'
  );
}

/** Given an UpdateType, should `minimumConfidence` apply to it? **/
export function isMinimumConfidenceApplicable(
  updateType: UpdateType | undefined,
): boolean {
  return (
    // data collection doesn't include digest updates
    updateType !== 'digest' &&
    // data collection doesn't include digest updates
    updateType !== 'pinDigest'
  );
}

export interface MinimumConfidenceCheckResult {
  isPending: boolean;
}

/**
 * Emitted by every `minimumReleaseAge` check which had no `releaseTimestamp` to
 * age against while `minimumReleaseAgeBehaviour=timestamp-optional`.
 *
 * Shared as a constant rather than a helper function so that each caller keeps
 * its own `logger.once` call site.
 */
export const missingReleaseTimestampWarning =
  "Some release(s) did not have a releaseTimestamp, but as we're running with minimumReleaseAgeBehaviour=timestamp-optional, proceeding. See debug logs for more information";

/**
 * Resolve the config an internal check runs against: merge the
 * `updateType`-scoped sub-config in, then apply the `packageRules` which match
 * on `updateType`.
 *
 * Shared by `filterInternalChecks()` and the digest-only check in
 * `lookupUpdates()`, so that both resolve `minimumReleaseAge` identically.
 */
export async function resolveUpdateTypeConfig<
  T extends Partial<LookupUpdateConfig & UpdateResult>,
>(config: T, updateType: UpdateType): Promise<T> {
  const configWithUpdateType = { ...config, updateType };
  const releaseConfig = mergeChildConfig(
    configWithUpdateType,
    configWithUpdateType[updateType]!,
  );
  return await applyPackageRules(releaseConfig, 'update-type');
}

/**
 * Checks whether a release satisfies `minimumConfidence`.
 *
 * Separate from `internalChecksFilter` to allow reuse.
 */
export async function checkMinimumConfidence(
  config: {
    minimumConfidence?: MergeConfidence;
    datasource?: string;
    packageName?: string;
  },
  currentVersion: string,
  candidateVersion: string,
  updateType: UpdateType,
): Promise<MinimumConfidenceCheckResult> {
  const { minimumConfidence, datasource, packageName } = config;
  if (!isActiveConfidenceLevel(minimumConfidence!)) {
    return { isPending: false };
  }

  const confidenceLevel =
    (await getMergeConfidenceLevel(
      datasource!,
      packageName!,
      currentVersion,
      candidateVersion,
      updateType,
    )) ?? 'neutral';
  return {
    isPending: !satisfiesConfidenceLevel(confidenceLevel, minimumConfidence!),
  };
}

export async function filterInternalChecks(
  config: Partial<LookupUpdateConfig & UpdateResult>,
  versioningApi: VersioningApi,
  bucket: string,
  sortedReleases: Release[],
): Promise<InternalChecksResult> {
  const { currentVersion, depName, internalChecksFilter } = config;
  let release: Release | undefined = undefined;
  let pendingChecks = false;
  let minimumReleaseAgeMs: number | undefined;
  // Each release held for its age, with the effective minimumReleaseAge that holds it.
  const heldForAge = new Map<string, number>();
  let pendingReleases: Release[] = [];
  if (internalChecksFilter === 'none') {
    // Don't care if minimumReleaseAge or minimumConfidence are unmet
    release = sortedReleases.pop();
  } else {
    const candidateVersionsWithoutReleaseTimestamp: Record<
      MinimumReleaseAgeBehaviour,
      string[]
    > = {
      'timestamp-required': [],
      'timestamp-optional': [],
    };

    // iterate through releases from highest to lowest, looking for the first which will pass checks if present
    for (let candidateRelease of sortedReleases.reverse()) {
      // merge the release data into dependency config
      const candidateConfig = mergeChildConfig(config, candidateRelease);
      const releaseConfig = await resolveUpdateTypeConfig(
        candidateConfig,
        classifyRelease(
          versioningApi,
          // TODO #22198
          currentVersion!,
          candidateRelease.version,
        ),
      );

      const updatedCandidateRelease = await postprocessRelease(
        releaseConfig,
        candidateRelease,
      );
      if (!updatedCandidateRelease) {
        continue;
      }
      candidateRelease = updatedCandidateRelease;

      // Now check for a minimumReleaseAge config
      const { updateType } = releaseConfig;

      const ageCheck = checkMinimumReleaseAge(
        releaseConfig,
        candidateRelease.releaseTimestamp,
      );
      if (ageCheck.minimumReleaseAgeMs) {
        if (!ageCheck.hasTimestamp) {
          const minimumReleaseAgeBehaviour =
            releaseConfig.minimumReleaseAgeBehaviour;
          // v8 ignore else -- TODO: add test #40625
          if (
            minimumReleaseAgeBehaviour === 'timestamp-required' ||
            minimumReleaseAgeBehaviour === 'timestamp-optional'
          ) {
            candidateVersionsWithoutReleaseTimestamp[
              minimumReleaseAgeBehaviour
            ].push(candidateRelease.version);
          }
        }

        if (ageCheck.isPending) {
          // v8 ignore else -- TODO: add test #40625
          if (ageCheck.hasTimestamp) {
            // Skip it if it doesn't pass checks
            logger.trace(
              { depName, check: 'minimumReleaseAge' },
              `Release ${candidateRelease.version} is pending status checks`,
            );
          } // or if there is no timestamp, and we're running in `minimumReleaseAgeBehaviour=timestamp-required`, skip it as we require a timestamp
          heldForAge.set(
            candidateRelease.version,
            ageCheck.minimumReleaseAgeMs,
          );
          pendingReleases.unshift(candidateRelease);
          continue;
        }
      }

      const confidenceCheck = await checkMinimumConfidence(
        releaseConfig,
        currentVersion!,
        candidateRelease.version,
        updateType!,
      );
      if (confidenceCheck.isPending) {
        logger.trace(
          { depName, check: 'minimumConfidence' },
          `Release ${candidateRelease.version} is pending status checks`,
        );
        pendingReleases.unshift(candidateRelease);
        continue;
      }
      // If we get to here, then the release is OK and we can stop iterating
      release = candidateRelease;
      break;
    }

    if (candidateVersionsWithoutReleaseTimestamp['timestamp-required'].length) {
      logger.once.debug(
        {
          depName,
          versions:
            candidateVersionsWithoutReleaseTimestamp['timestamp-required'],
          check: 'minimumReleaseAge',
        },
        `Marking ${candidateVersionsWithoutReleaseTimestamp['timestamp-required'].length} release(s) as pending, as they do not have a releaseTimestamp and we're running with minimumReleaseAgeBehaviour=timestamp-required`,
      );
    }

    if (candidateVersionsWithoutReleaseTimestamp['timestamp-optional'].length) {
      logger.once.warn(missingReleaseTimestampWarning);
      logger.once.debug(
        {
          depName,
          versions:
            candidateVersionsWithoutReleaseTimestamp['timestamp-optional'],
          check: 'minimumReleaseAge',
        },
        `${candidateVersionsWithoutReleaseTimestamp['timestamp-optional'].length} release(s) did not have a releaseTimestamp, but as we're running with minimumReleaseAgeBehaviour=timestamp-optional, proceeding`,
      );
    }

    // v8 ignore else -- TODO: add test #40625
    if (!release && pendingReleases.length) {
      // If all releases were pending then just take the highest
      logger.trace(
        { depName, bucket },
        'All releases are pending - using latest',
      );
      release = pendingReleases.pop();
      // None are pending anymore because we took the latest, so empty the array
      pendingReleases = [];
      if (internalChecksFilter === 'strict') {
        pendingChecks = true;
        minimumReleaseAgeMs = heldForAge.get(release!.version);
      }
    }
  }

  return { release, pendingChecks, pendingReleases, minimumReleaseAgeMs };
}
