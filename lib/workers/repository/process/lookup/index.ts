import {
  isNonEmptyArray,
  isNonEmptyString,
  isString,
  isUndefined,
} from '@sindresorhus/is';
import { mergeChildConfig } from '../../../../config/index.ts';
import type { ValidationMessage } from '../../../../config/types.ts';
import { CONFIG_VALIDATION } from '../../../../constants/error-messages.ts';
import { logger } from '../../../../logger/index.ts';
import {
  getDatasourceFor,
  getDefaultVersioning,
} from '../../../../modules/datasource/common.ts';
import type {
  Release,
  ReleaseResult,
} from '../../../../modules/datasource/index.ts';
import {
  applyDatasourceFilters,
  getRawPkgReleases,
  isGetPkgReleasesConfig,
  supportsDigests,
} from '../../../../modules/datasource/index.ts';
import { postprocessRelease } from '../../../../modules/datasource/postprocess-release.ts';
import { isPseudoVersion } from '../../../../modules/versioning/gomod/index.ts';
import * as allVersioning from '../../../../modules/versioning/index.ts';
import { ExternalHostError } from '../../../../types/errors/external-host-error.ts';
import { assignKeys } from '../../../../util/assign-keys.ts';
import { getElapsedDays } from '../../../../util/date.ts';
import { applyPackageRules } from '../../../../util/package-rules/index.ts';
import { regEx } from '../../../../util/regex.ts';
import { Result } from '../../../../util/result.ts';
import { safeStringify } from '../../../../util/stringify.ts';
import type { Timestamp } from '../../../../util/timestamp.ts';
import { withoutUrlCredentials } from '../../../../util/url.ts';
import { calculateAbandonment } from './abandonment.ts';
import { groupReleasesIntoBuckets } from './bucket.ts';
import { getNewestMatchingVersion, resolveCurrentVersion } from './current.ts';
import type { DigestLikeUpdate } from './digest.ts';
import {
  applyMinimumReleaseAgeToDigestUpdate,
  couldApplyMinimumReleaseAgeToDigest,
  resolveUpdateDigests,
  shouldPinDigests,
} from './digest.ts';
import { filterVersions } from './filter.ts';
import { filterInternalChecks } from './filter-checks.ts';
import { generateUpdate } from './generate.ts';
import { resolveRangeStrategy } from './range-strategy.ts';
import { getRollbackUpdate } from './rollback.ts';
import { calculateMostRecentTimestamp } from './timestamps.ts';
import type { LookupUpdateConfig, UpdateResult } from './types.ts';
import {
  addReplacementUpdateIfValid,
  isReplacementRulesConfigured,
  stripNoopUpdates,
} from './utils.ts';
import {
  matchVersionCompatibility,
  restoreVersionCompatibility,
} from './version-compatibility.ts';
import {
  applyVulnerabilityFixFilter,
  findVulnerabilityFixFallback,
} from './vulnerability.ts';

async function getTimestamp(
  config: LookupUpdateConfig,
  versions: Release[],
  version: string,
  versioningApi: allVersioning.VersioningApi,
): Promise<Timestamp | null | undefined> {
  const currentRelease = versions.find(
    (v) =>
      versioningApi.isValid(v.version) &&
      versioningApi.equals(v.version, version),
  );

  if (!currentRelease) {
    return null;
  }

  if (currentRelease.releaseTimestamp) {
    return currentRelease.releaseTimestamp;
  }

  const remoteRelease = await postprocessRelease(config, currentRelease);
  return remoteRelease?.releaseTimestamp;
}

function isCompatibleRelease(
  release: Release,
  config: LookupUpdateConfig,
  versioningApi: allVersioning.VersioningApi,
  compareValue: string | undefined,
  unconstrainedValue: boolean,
): boolean {
  if (config.isLockfileOnly) {
    return true;
  }

  // Leave only compatible versions
  return (
    unconstrainedValue ||
    versioningApi.isCompatible(release.version, compareValue)
  );
}

export async function lookupUpdates(
  inconfig: LookupUpdateConfig,
): Promise<Result<UpdateResult>> {
  let config: LookupUpdateConfig = { ...inconfig };
  config.versioning ??= getDefaultVersioning(config.datasource);

  const versioningApi = allVersioning.get(config.versioning);

  let dependency: ReleaseResult | null = null;
  const res: UpdateResult = {
    versioning: config.versioning,
    updates: [],
    warnings: [],
  };
  // Timestamp of the release a `digest`/`pinDigest` update's current value currently resolves to (the newest version matching it, regardless of `rangeStrategy`), as opposed to `res.currentVersionTimestamp` which tracks whatever the configured rangeStrategy resolves `currentVersion` to (e.g. the oldest for `bump`)
  let newestMatchingVersionTimestamp: Timestamp | null | undefined;
  // The `digest` update for `config.currentDigest` (if one is added), so its age check can run after `newDigest` is fetched and no-op updates are stripped.
  let digestUpdate: DigestLikeUpdate | undefined;

  try {
    logger.trace(
      {
        dependency: config.packageName,
        currentValue: config.currentValue,
      },
      'lookupUpdates',
    );
    if (config.currentValue && !isString(config.currentValue)) {
      // If currentValue is not a string, then it's invalid
      logger.debug(
        `Invalid currentValue for ${config.packageName}: ${safeStringify(config.currentValue)} (${typeof config.currentValue})`,
      );
      res.skipReason = 'invalid-value';
      return Result.ok(res);
    }
    if (!isGetPkgReleasesConfig(config)) {
      res.skipReason = 'invalid-config';
      return Result.ok(res);
    }
    if (!getDatasourceFor(config.datasource)) {
      res.skipReason = 'invalid-config';
      const packageName = withoutUrlCredentials(config.packageName);
      res.warnings.push({
        topic: packageName,
        message: `Unknown datasource "${config.datasource}" for package ${packageName}`,
      });
      return Result.ok(res);
    }
    let compareValue =
      config.isLockfileOnly && config.lockedVersion
        ? config.lockedVersion
        : config.currentValue;
    const versionCompatibilityMatch = matchVersionCompatibility(config);
    if (versionCompatibilityMatch) {
      compareValue = versionCompatibilityMatch.compareValue;
      config.currentCompatibility =
        versionCompatibilityMatch.currentCompatibility;
      res.currentCompatibility = versionCompatibilityMatch.currentCompatibility;
    }

    const isValid =
      isString(compareValue) && versioningApi.isValid(compareValue);

    const unconstrainedValue =
      !!config.lockedVersion && isUndefined(config.currentValue);

    if (isValid || unconstrainedValue) {
      if (
        !config.updatePinnedDependencies &&
        !config.isLockfileOnly &&
        // TODO #22198
        versioningApi.isSingleVersion(compareValue!)
      ) {
        res.skipReason = 'is-pinned';
        return Result.ok(res);
      }

      const { val: releaseResult, err: lookupError } = await getRawPkgReleases(
        config,
      )
        .transform((res) => calculateMostRecentTimestamp(versioningApi, res))
        .transform((res) => calculateAbandonment(res, config))
        .transform((res) => applyDatasourceFilters(res, config))
        .unwrap();

      if (lookupError instanceof Error) {
        throw lookupError;
      }

      if (lookupError) {
        // If dependency lookup fails then warn and return
        const packageName = withoutUrlCredentials(config.packageName);
        const warning: ValidationMessage = {
          topic: packageName,
          message: `Failed to look up ${config.datasource} package ${packageName}: ${lookupError}`,
        };
        logger.debug(
          {
            dependency: config.packageName,
            packageFile: config.packageFile,
          },
          warning.message,
        );
        // TODO: return warnings in own field
        res.warnings.push(warning);
        return Result.ok(res);
      }

      dependency = releaseResult;

      if (dependency.deprecationMessage) {
        logger.debug(
          `Found deprecationMessage for ${config.datasource} package ${config.packageName}`,
        );
      }

      assignKeys(res, dependency, [
        'deprecationMessage',
        'sourceUrl',
        'registryUrl',
        'effectiveDatasource',
        'sourceDirectory',
        'homepage',
        'changelogUrl',
        'dependencyUrl',
        'lookupName',
        'packageScope',
        'mostRecentTimestamp',
        'isAbandoned',
        'respectLatest',
      ]);

      const latestVersion = dependency.tags?.latest;
      // Filter out any results from datasource that don't comply with our versioning
      let allVersions = dependency.releases.filter((release) =>
        versioningApi.isVersion(release.version),
      );
      const allReleaseVersions = new Set(allVersions.map((r) => r.version));
      // The datasources used in these tests always return at least one
      // version-like release, so neither this block nor the currentDigest
      // check inside it is reached. A lookup whose releases are all
      // unversioned tags does not get here either - with a digest configured
      // it takes the digest-only path above instead - see #40625
      // istanbul ignore if
      if (allVersions.length === 0) {
        const message = `Found no results from datasource that look like a version`;
        logger.info(
          {
            dependency: config.packageName,
            result: dependency,
          },
          message,
        );
        if (!config.currentDigest) {
          return Result.ok(res);
        }
      }
      // Reapply package rules in case we missed something from sourceUrl
      config = await applyPackageRules(
        {
          ...config,
          sourceUrl: res.sourceUrl,
          effectiveDatasource: res.effectiveDatasource,
        },
        'source-url',
      );
      if (config.followTag) {
        const taggedVersion = dependency.tags?.[config.followTag];
        if (!taggedVersion) {
          const packageName = withoutUrlCredentials(config.packageName);
          res.warnings.push({
            topic: packageName,
            message: `Can't find version with tag ${config.followTag} for ${config.datasource} package ${packageName}`,
          });
          return Result.ok(res);
        }
        allVersions = allVersions.filter((v) => {
          if (v.version === taggedVersion) {
            return true;
          }
          return (
            v.version === compareValue &&
            versioningApi.isGreaterThan(taggedVersion, compareValue)
          );
        });
      }

      const inRangeOnlyStrategy = config.rangeStrategy === 'in-range-only';
      // Check that existing constraint can be satisfied
      const restrictsToRange = inRangeOnlyStrategy || config.rollbackPrs;
      const allSatisfyingVersions =
        restrictsToRange && !unconstrainedValue
          ? allVersions.filter((v) =>
              // TODO #22198
              versioningApi.matches(v.version, compareValue!),
            )
          : allVersions;
      if (!allSatisfyingVersions.length) {
        logger.debug(
          `Found no satisfying versions with '${config.versioning}' versioning`,
        );
      }

      if (config.rollbackPrs && !allSatisfyingVersions.length) {
        const rollback = getRollbackUpdate(config, allVersions, versioningApi);
        // istanbul ignore if
        if (!rollback) {
          const packageName = withoutUrlCredentials(config.packageName);
          res.warnings.push({
            topic: packageName,
            // TODO: types (#22198)
            message: `Can't find version matching ${compareValue!} for ${
              config.datasource
            } package ${packageName}`,
          });
          return Result.ok(res);
        }
        res.updates.push(rollback);
      }
      let rangeStrategy = resolveRangeStrategy(config);

      const currentVersion = resolveCurrentVersion(
        compareValue,
        config.lockedVersion,
        versioningApi,
        rangeStrategy,
        latestVersion,
        allVersions,
      );

      if (!currentVersion) {
        // v8 ignore else -- TODO: add test #40625
        if (!config.lockedVersion) {
          logger.debug(
            `No currentVersion or lockedVersion found for ${config.packageName}`,
          );
          res.skipReason = 'invalid-value';
        }
        return Result.ok(res);
      }

      res.currentVersion = currentVersion;

      // Use lockedVersion for the timestamp lookup when available, because
      // res.currentVersion is later overwritten to lockedVersion (see below).
      // Without this, strategies like "replace" would compute the timestamp
      // for the highest satisfying version (e.g. 1.4.1) while the reported
      // currentVersion ends up being the locked one (e.g. 1.0.0).
      const versionForTimestamp = config.lockedVersion ?? currentVersion;
      const currentVersionTimestamp = await getTimestamp(
        config,
        allVersions,
        versionForTimestamp,
        versioningApi,
      );

      if (isNonEmptyString(currentVersionTimestamp)) {
        res.currentVersionTimestamp = currentVersionTimestamp;
        res.currentVersionAgeInDays = getElapsedDays(currentVersionTimestamp);

        if (
          config.packageRules?.some((rule) =>
            isNonEmptyString(rule.matchCurrentAge),
          )
        ) {
          // Reapply package rules to check matches for matchCurrentAge
          config = await applyPackageRules(
            { ...config, currentVersionTimestamp },
            'current-timestamp',
          );
        }
      }

      if (
        config.currentDigest
          ? couldApplyMinimumReleaseAgeToDigest(config, 'digest')
          : shouldPinDigests(config) &&
            couldApplyMinimumReleaseAgeToDigest(config, 'pinDigest')
      ) {
        const newestMatchingVersion = getNewestMatchingVersion(
          compareValue,
          versioningApi,
          latestVersion,
          allVersions,
        );
        if (newestMatchingVersion) {
          newestMatchingVersionTimestamp = await getTimestamp(
            config,
            allVersions,
            newestMatchingVersion,
            versioningApi,
          );
        }
      }

      if (
        compareValue &&
        currentVersion &&
        rangeStrategy === 'pin' &&
        !versioningApi.isSingleVersion(compareValue)
      ) {
        const newValue =
          versioningApi.getPinnedValue?.(currentVersion) ?? currentVersion;
        res.updates.push({
          updateType: 'pin',
          isPin: true,
          newValue,
          newVersion: currentVersion,
          newMajor: versioningApi.getMajor(currentVersion)!,
        });
      }
      if (rangeStrategy === 'pin') {
        // Fall back to replace once pinning logic is done
        rangeStrategy = 'replace';
      }
      // A non-version can only get this far via a locked version under
      // rangeStrategy=pin, but the timestamp lookup above calls `equals()` on
      // it first and throws - see #40625
      // istanbul ignore if
      if (!versioningApi.isVersion(currentVersion)) {
        res.skipReason = 'invalid-version';
        return Result.ok(res);
      }
      const releasesToFilter = inRangeOnlyStrategy
        ? allSatisfyingVersions
        : allVersions;
      // Filter latest, unstable, etc
      // TODO #22198
      let filteredReleases = filterVersions(
        config,
        currentVersion,
        latestVersion!,
        releasesToFilter,
        versioningApi,
      ).filter((release) =>
        isCompatibleRelease(
          release,
          config,
          versioningApi,
          compareValue,
          unconstrainedValue,
        ),
      );
      let fixFallbackCandidates: Release[] = [];
      if (
        config.isVulnerabilityAlert &&
        config.vulnerabilityFixStrategy !== 'highest' &&
        isNonEmptyArray(config.vulnerabilityFixVersions)
      ) {
        fixFallbackCandidates = filterVersions(
          { ...config, allowedVersions: undefined },
          currentVersion,
          latestVersion!,
          releasesToFilter,
          versioningApi,
        ).filter((release) =>
          isCompatibleRelease(
            release,
            config,
            versioningApi,
            compareValue,
            unconstrainedValue,
          ),
        );
      }
      const vulnerabilityFix = applyVulnerabilityFixFilter(
        config,
        res,
        versioningApi,
        filteredReleases,
      );
      filteredReleases = vulnerabilityFix.releases;
      const { shrinkedViaVulnerability } = vulnerabilityFix;

      const buckets = groupReleasesIntoBuckets(
        config,
        currentVersion,
        filteredReleases,
        versioningApi,
      );
      const depResultConfig = mergeChildConfig(config, res);
      for (const [bucket, releases] of Object.entries(buckets)) {
        const sortedReleases = releases.sort((r1, r2) =>
          versioningApi.sortVersions(r1.version, r2.version),
        );
        let { release, pendingChecks, pendingReleases } =
          await filterInternalChecks(
            depResultConfig,
            versioningApi,
            bucket,
            sortedReleases,
          );
        if (
          release &&
          pendingChecks &&
          shrinkedViaVulnerability &&
          fixFallbackCandidates.length
        ) {
          const fallback = await findVulnerabilityFixFallback(
            depResultConfig,
            versioningApi,
            bucket,
            release,
            fixFallbackCandidates,
          );
          if (fallback) {
            pendingReleases = [release];
            release = fallback;
            pendingChecks = false;
          }
        }
        // `filterInternalChecks()` normally yields a release, falling back to
        // the newest pending one; only a datasource rejecting every candidate
        // during postprocessing leaves none - see #40625
        // istanbul ignore next
        if (!release) {
          return Result.ok(res);
        }
        const newVersion = release.version;
        const update = await generateUpdate(
          config,
          config.isLockfileOnly ? config.currentValue : compareValue,
          versioningApi,
          // TODO #22198

          rangeStrategy!,
          config.lockedVersion ?? currentVersion,
          bucket,
          release,
          allReleaseVersions,
        );

        // An update between two pseudo-versions of the same module changes the
        // commit and nothing else, so it is a digest update - see #29034
        if (
          config.manager === 'gomod' &&
          isPseudoVersion(compareValue) &&
          isPseudoVersion(update.newValue) &&
          config.currentDigest !== update.newDigest
        ) {
          update.updateType = 'digest';

          // As this has already been processed by `filterInternalChecks()`, but we're changing the `updateType`, we need to apply the digest-scoped minimumReleaseAge rules.
          // `currentVersionWasResolved` only matters for `pinDigest`, which `update.updateType` never is here - true is a safe constant.
          await applyMinimumReleaseAgeToDigestUpdate(
            update as DigestLikeUpdate,
            config,
            res,
            true,
            release.releaseTimestamp,
          );
        }

        if (pendingChecks) {
          update.pendingChecks = pendingChecks;
        }

        if (pendingReleases.length) {
          update.pendingVersions = pendingReleases.map((r) => r.version);
        }
        if (!update.newValue || update.newValue === compareValue) {
          if (!config.lockedVersion) {
            continue;
          }
          // istanbul ignore if
          if (rangeStrategy === 'bump') {
            logger.trace(
              {
                packageName: config.packageName,
                currentValue: config.currentValue,
                lockedVersion: config.lockedVersion,
                newVersion,
              },
              'Skipping bump because newValue is the same',
            );
            continue;
          }
          res.isSingleVersion = true;
        }
        res.isSingleVersion ??=
          isString(update.newValue) &&
          versioningApi.isSingleVersion(update.newValue);
        // Nothing but a rollback should ever propose a lower version, so a
        // downgrade means the lookup went wrong and the update is dropped - see
        // #29921. A versioning which reports each value as greater than the
        // other has no order between them (e.g. aws-machine-image relies on the
        // datasource order), so no downgrade can be claimed.
        if (
          update.updateType !== 'rollback' &&
          update.newValue &&
          versioningApi.isVersion(update.newValue) &&
          compareValue &&
          versioningApi.isVersion(compareValue) &&
          versioningApi.isGreaterThan(compareValue, update.newValue) &&
          !versioningApi.isGreaterThan(update.newValue, compareValue)
        ) {
          logger.warn(
            {
              packageName: config.packageName,
              currentValue: config.currentValue,
              compareValue,
              currentVersion: config.currentVersion,
              update,
              allVersionsLength: allVersions.length,
              filteredReleaseVersions: filteredReleases.map((r) => r.version),
              shrinkedViaVulnerability,
            },
            'Unexpected downgrade detected: skipping',
          );
        } else {
          res.updates.push(update);
        }
      }
    } else if (compareValue) {
      logger.debug(
        `Dependency ${config.packageName} has unsupported/unversioned value ${compareValue} (versioning=${config.versioning})`,
      );

      if (!shouldPinDigests(config) && !config.currentDigest) {
        if (config.pinDigests) {
          logger.debug(
            `Skipping ${config.packageName} because the manager cannot pin a digest`,
          );
        } else {
          logger.debug(
            `Skipping ${config.packageName} because no currentDigest or pinDigests`,
          );
        }
        res.skipReason = 'invalid-value';
      } else {
        delete res.skipReason;
      }
    } else {
      res.skipReason = 'invalid-value';
    }

    if (isReplacementRulesConfigured(config)) {
      addReplacementUpdateIfValid(res.updates, config);
    } else if (dependency?.replacementName && dependency.replacementVersion) {
      res.updates.push({
        updateType: 'replacement',
        newName: dependency.replacementName,
        newValue: dependency.replacementVersion,
      });
    }

    // Record if the dep is fixed to a version
    if (config.lockedVersion) {
      res.currentVersion = config.lockedVersion;
      res.fixedVersion = config.lockedVersion;
    } else if (compareValue && versioningApi.isSingleVersion(compareValue)) {
      res.fixedVersion = compareValue.replace(regEx(/^=+/), '');
    }

    // massage versionCompatibility
    restoreVersionCompatibility(config, compareValue, res.updates);

    // Add digests if necessary
    if (supportsDigests(config.datasource)) {
      if (config.currentDigest) {
        if (!config.digestOneAndOnly || !res.updates.length) {
          // digest update - age-checked after the strip below, once newDigest is known
          digestUpdate = {
            updateType: 'digest',
            newValue: config.currentValue,
          };
          res.updates.push(digestUpdate);
        }
      } else if (config.pinDigests && config.digestPinningUnsupported) {
        logger.debug(
          `Not pinning the digest of ${config.packageName} because the manager cannot write it`,
        );
      } else if (
        shouldPinDigests(config) &&
        // only update the digest in the package file if it's managed by us
        !config.digestManagedExternally &&
        // Create a pin only if one doesn't already exists
        // v8 ignore else -- TODO: add test #40625
        !res.updates.some((update) => update.updateType === 'pin')
      ) {
        // pin digest
        const pinDigestUpdate: DigestLikeUpdate = {
          isPinDigest: true,
          updateType: 'pinDigest',
          newValue: config.currentValue,
        };
        await applyMinimumReleaseAgeToDigestUpdate(
          pinDigestUpdate,
          config,
          res,
          isValid || unconstrainedValue,
          newestMatchingVersionTimestamp,
        );
        res.updates.push(pinDigestUpdate);
      }
      if (versioningApi.valueToVersion) {
        // TODO #22198
        res.currentVersion = versioningApi.valueToVersion(res.currentVersion!);
        for (const update of res.updates) {
          // TODO #22198
          update.newVersion = versioningApi.valueToVersion(update.newVersion!);
        }
      }
      if (res.registryUrl) {
        config.registryUrls = [res.registryUrl];
      }

      // update digest for all
      await resolveUpdateDigests(config, res, dependency);
    }

    if (res.updates.length) {
      delete res.skipReason;
    }
    // Strip out any non-changed ones
    res.updates = stripNoopUpdates(config, res.updates);

    // If there is a digest update proposed which is in the pending updates for this dependency, ensure that `minimumReleaseAge` is applied.
    // `currentVersionWasResolved` only matters for `pinDigest`, which `digestUpdate` never is - true is a safe constant.
    if (digestUpdate && res.updates.includes(digestUpdate)) {
      await applyMinimumReleaseAgeToDigestUpdate(
        digestUpdate,
        config,
        res,
        true,
        newestMatchingVersionTimestamp,
      );
    }

    const release =
      res.updates.length > 0
        ? (dependency?.releases.find(
            (r) => r.version === res.updates[0].newValue,
          ) ??
          dependency?.releases.find(
            (r) => r.version === res.updates[0].newVersion,
          ))
        : null;

    if (release?.changelogContent) {
      res.changelogContent = release.changelogContent;
      res.changelogUrl = release.changelogUrl;
    }
  } catch (err) /* istanbul ignore next */ {
    if (err instanceof ExternalHostError) {
      return Result.err(err);
    }

    if (err instanceof Error && err.message === CONFIG_VALIDATION) {
      return Result.err(err);
    }

    logger.error(
      {
        currentDigest: config.currentDigest,
        currentValue: config.currentValue,
        datasource: config.datasource,
        packageName: config.packageName,
        digestOneAndOnly: config.digestOneAndOnly,
        followTag: config.followTag,
        lockedVersion: config.lockedVersion,
        packageFile: config.packageFile,
        pinDigests: config.pinDigests,
        rollbackPrs: config.rollbackPrs,
        isVulnerabilityAlert: config.isVulnerabilityAlert,
        updatePinnedDependencies: config.updatePinnedDependencies,
        err,
      },
      'lookupUpdates error',
    );
    res.skipReason = 'internal-error';
  }
  return Result.ok(res);
}
