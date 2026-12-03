import { isNullOrUndefined } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import semver from 'semver';
import { CONFIG_VALIDATION } from '../../../../constants/error-messages.ts';
import { logger } from '../../../../logger/index.ts';
import type { Release } from '../../../../modules/datasource/types.ts';
import type { VersioningApi } from '../../../../modules/versioning/index.ts';
import { regEx } from '../../../../util/regex.ts';
import { getRegexPredicate } from '../../../../util/string-match.ts';
import * as template from '../../../../util/template/index.ts';
import type { FilterConfig } from './types.ts';

function isReleaseStable(
  release: Release,
  versioningApi: VersioningApi,
): boolean {
  if (!versioningApi.isStable(release.version)) {
    return false;
  }

  if (release.isStable === false) {
    return false;
  }

  return true;
}

const calendarVersion = regEx(
  /^(?<date>\d{8}|\d{4}-\d{2}-\d{2})(?:[.-]?[a-z][a-z\d.-]*)?$/i,
);

function hasCalendarMajor(version: string, major: number): boolean {
  const date = calendarVersion.exec(version)?.groups?.date;
  if (!date || date.replaceAll('-', '') !== major.toString()) {
    return false;
  }
  return DateTime.fromISO(date, { zone: 'utc' }).isValid;
}

function filterByMaxMajorIncrement(
  releases: Release[],
  currentVersion: string,
  configuredLimit: number | null | undefined,
  versioningApi: VersioningApi,
  depName: string,
): Release[] {
  const maxMajorIncrement = configuredLimit ?? 500;
  if (maxMajorIncrement <= 0) {
    return releases;
  }
  const currentMajor = versioningApi.getMajor(currentVersion);
  /* v8 ignore next -- shouldn't happen */
  if (currentMajor === null) {
    return releases;
  }
  const allowCalendarUpdates =
    isNullOrUndefined(configuredLimit) &&
    hasCalendarMajor(currentVersion, currentMajor);
  return releases.filter((r) => {
    const releaseMajor = versioningApi.getMajor(r.version);
    /* v8 ignore next -- shouldn't happen */
    if (releaseMajor === null) {
      return true;
    }
    const majorIncrement = releaseMajor - currentMajor;
    if (majorIncrement <= maxMajorIncrement) {
      return true;
    }
    if (allowCalendarUpdates && hasCalendarMajor(r.version, releaseMajor)) {
      return true;
    }
    logger.once.debug(
      `Skipping ${depName}@${r.version} because major increment ${majorIncrement} exceeds maxMajorIncrement ${maxMajorIncrement}`,
    );
    return false;
  });
}

export function filterVersions(
  config: FilterConfig,
  currentVersion: string,
  latestVersion: string,
  releases: Release[],
  versioningApi: VersioningApi,
): Release[] {
  const { ignoreUnstable, ignoreDeprecated, respectLatest, maxMajorIncrement } =
    config;

  /* v8 ignore next -- shouldn't happen */
  if (!currentVersion) {
    return [];
  }

  // Leave only versions greater than current
  const versionedReleases = releases.filter((r) =>
    versioningApi.isVersion(r.version),
  );
  let filteredReleases = versionedReleases.filter((r) =>
    versioningApi.isGreaterThan(r.version, currentVersion),
  );

  const currentRelease = versioningApi.isVersion(currentVersion)
    ? versionedReleases.find((r) =>
        versioningApi.equals(r.version, currentVersion),
      )
    : undefined;

  // Don't upgrade from non-deprecated to deprecated
  if (ignoreDeprecated && currentRelease && !currentRelease.isDeprecated) {
    filteredReleases = filteredReleases.filter((r) => {
      if (r.isDeprecated) {
        logger.trace(
          `Skipping ${config.depName!}@${r.version} because it is deprecated`,
        );
        return false;
      }
      return true;
    });
  }

  filteredReleases = filterByMaxMajorIncrement(
    filteredReleases,
    currentVersion,
    maxMajorIncrement,
    versioningApi,
    config.depName!,
  );

  const currentMajor = versioningApi.getMajor(currentVersion);
  const currentMinor = versioningApi.getMinor(currentVersion);
  const currentPatch = versioningApi.getPatch(currentVersion);

  if (config.allowedVersions) {
    const input = {
      currentVersion,
      major: currentMajor,
      minor: currentMinor,
      patch: currentPatch,
    };
    const allowedVersions = template.compile(config.allowedVersions, input);
    const isAllowedPred = getRegexPredicate(allowedVersions);
    if (isAllowedPred) {
      filteredReleases = filteredReleases.filter(({ version }) =>
        isAllowedPred(version),
      );
    } else if (versioningApi.isValid(allowedVersions)) {
      filteredReleases = filteredReleases.filter((r) =>
        versioningApi.matches(r.version, allowedVersions),
      );
    } else if (semver.validRange(allowedVersions)) {
      logger.debug(
        { depName: config.depName },
        'Falling back to npm semver syntax for allowedVersions',
      );
      filteredReleases = filteredReleases.filter((r) =>
        semver.satisfies(
          semver.valid(r.version)
            ? r.version
            : /* v8 ignore start: only for a version the configured versioning accepts but semver cannot parse, e.g. a four-part docker tag, see #40625 */ semver.coerce(
                r.version,
              )!,
          /* v8 ignore stop */
          allowedVersions,
        ),
      );
    } else {
      const error = new Error(CONFIG_VALIDATION);
      error.validationSource = 'config';
      error.validationError = 'Invalid `allowedVersions`';
      error.validationMessage = `The following allowedVersions does not parse as a valid version or range with versioning=${JSON.stringify(config.versioning)}: ${JSON.stringify(allowedVersions)}`;
      throw error;
    }
  }

  if (config.followTag) {
    return filteredReleases;
  }

  if (
    respectLatest &&
    latestVersion &&
    !versioningApi.isGreaterThan(currentVersion, latestVersion)
  ) {
    filteredReleases = filteredReleases.filter(
      (r) => !versioningApi.isGreaterThan(r.version, latestVersion),
    );
  }

  if (!ignoreUnstable) {
    return filteredReleases;
  }

  if (currentRelease && isReleaseStable(currentRelease, versioningApi)) {
    return filteredReleases.filter((r) => isReleaseStable(r, versioningApi));
  }

  return filteredReleases.filter((r) => {
    if (isReleaseStable(r, versioningApi)) {
      return true;
    }

    const major = versioningApi.getMajor(r.version);

    if (major !== currentMajor) {
      return false;
    }

    if (versioningApi.allowUnstableMajorUpgrades) {
      return true;
    }

    const minor = versioningApi.getMinor(r.version);
    const patch = versioningApi.getPatch(r.version);

    return minor === currentMinor && patch === currentPatch;
  });
}
