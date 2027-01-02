import { isString } from '@sindresorhus/is';
import { mergeChildConfig } from '../../../../config/index.ts';
import { logger } from '../../../../logger/index.ts';
import type { Release } from '../../../../modules/datasource/index.ts';
import {
  applyDatasourceFilters,
  getRawPkgReleases,
} from '../../../../modules/datasource/index.ts';
import { postprocessRelease } from '../../../../modules/datasource/postprocess-release.ts';
import type { LookupUpdate } from '../../../../modules/manager/types.ts';
import type { VersioningApi } from '../../../../modules/versioning/index.ts';
import { getElapsedDays } from '../../../../util/date.ts';
import {
  calculateMinimumReleaseAgeMs,
  checkMinimumReleaseAge,
} from '../../../../util/minimum-release-age.ts';
import {
  missingReleaseTimestampWarning,
  resolveUpdateTypeConfig,
} from './filter-checks.ts';
import type { LookupUpdateConfig, UpdateResult } from './types.ts';
import { matchVersionCompatibility } from './version-compatibility.ts';

/** A `replacement` update, which always names the package that replaces the dependency. */
export interface ReplacementUpdate extends LookupUpdate {
  updateType: 'replacement';
  newName: string;
}

export function isReplacementUpdate(
  update: LookupUpdate,
): update is ReplacementUpdate {
  return update.updateType === 'replacement' && isString(update.newName);
}

/**
 * Returns the newest release of the replacement package which matches the new value of `update`, or `null` if there is none.
 */
async function getReplacementRelease(
  update: ReplacementUpdate,
  config: LookupUpdateConfig,
  versioningApi: VersioningApi,
): Promise<Release | null> {
  // The new value still has its compatibility part, which the datasource filters strip from the versions of the releases
  const compatibility = matchVersionCompatibility({
    currentValue: update.newValue,
    versionCompatibility: config.versionCompatibility,
    packageName: update.newName,
  });
  const newValue = compatibility?.compareValue ?? update.newValue;
  if (!isString(newValue) || !versioningApi.isValid(newValue)) {
    return null;
  }

  const lookupConfig: LookupUpdateConfig = {
    ...config,
    packageName: update.newName,
    currentCompatibility: compatibility?.currentCompatibility,
  };
  const { val: replacement, err: lookupError } = await getRawPkgReleases(
    lookupConfig,
  )
    .transform((res) => applyDatasourceFilters(res, lookupConfig))
    .unwrap();

  if (lookupError instanceof Error) {
    throw lookupError;
  }

  if (lookupError) {
    logger.debug(
      { dependency: config.packageName, packageFile: config.packageFile },
      `Failed to look up ${config.datasource} replacement package ${update.newName}: ${lookupError}`,
    );
    return null;
  }

  const versions = replacement.releases
    .map((release) => release.version)
    .filter((version) => versioningApi.isVersion(version));
  const version = versioningApi.getSatisfyingVersion(versions, newValue);
  const release = replacement.releases.find((r) => r.version === version);
  if (!release) {
    return null;
  }

  if (release.releaseTimestamp) {
    return release;
  }

  return await postprocessRelease(
    { ...lookupConfig, registryUrl: replacement.registryUrl },
    release,
  );
}

/**
 * Sets the `releaseTimestamp` of a `replacement` update and applies `minimumReleaseAge`/`internalChecksFilter` to it, as replacement updates are not run through `filterInternalChecks()`.
 *
 * The replacement package is only looked up if `minimumReleaseAge` applies to the update.
 */
export async function applyMinimumReleaseAgeToReplacementUpdate(
  update: ReplacementUpdate,
  config: LookupUpdateConfig,
  res: UpdateResult,
  versioningApi: VersioningApi,
): Promise<void> {
  const releaseConfig = await resolveUpdateTypeConfig(
    mergeChildConfig(config, res),
    update.updateType,
  );
  if (!calculateMinimumReleaseAgeMs(releaseConfig)) {
    return;
  }

  const release = await getReplacementRelease(update, config, versioningApi);
  const releaseTimestamp = release?.releaseTimestamp;
  if (releaseTimestamp) {
    update.releaseTimestamp = releaseTimestamp;
    update.newVersionAgeInDays = getElapsedDays(releaseTimestamp);
  }

  const ageCheck = checkMinimumReleaseAge(releaseConfig, releaseTimestamp);

  // Mirror filterInternalChecks()'s logging so a held/passed replacement update is diagnosable.
  if (!ageCheck.hasTimestamp) {
    if (releaseConfig.minimumReleaseAgeBehaviour === 'timestamp-optional') {
      logger.once.warn(missingReleaseTimestampWarning);
    }

    logger.once.debug(
      {
        depName: config.depName,
        newName: update.newName,
        newValue: update.newValue,
        minimumReleaseAgeBehaviour: releaseConfig.minimumReleaseAgeBehaviour,
        check: 'minimumReleaseAge',
      },
      `replacement update of ${config.depName} has no releaseTimestamp to age against`,
    );
  }

  if (!ageCheck.isPending) {
    return;
  }

  logger.trace(
    {
      depName: config.depName,
      newName: update.newName,
      newValue: update.newValue,
      releaseTimestamp,
      check: 'minimumReleaseAge',
    },
    'replacement update is pending minimumReleaseAge status checks',
  );

  // internalChecksFilter is read from the unmerged top-level config, like filterInternalChecks().
  if (config.internalChecksFilter === 'strict') {
    update.pendingChecks = true;
  }
}
