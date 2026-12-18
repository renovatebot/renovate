import { isNullOrUndefined, isUndefined } from '@sindresorhus/is';
import type {
  PackageRule,
  PackageRuleInputConfig,
} from '../../config/types.ts';
import { logger } from '../../logger/index.ts';
import * as allVersioning from '../../modules/versioning/index.ts';
import * as semverCoerced from '../../modules/versioning/semver-coerced/index.ts';
import type { VersioningApi } from '../../modules/versioning/types.ts';
import { getRegexPredicate } from '../string-match.ts';
import { Matcher } from './base.ts';

function matchesCurrentValue(
  versioningApi: VersioningApi,
  matchCurrentVersionStr: string,
  currentValue: string | null | undefined,
): boolean {
  return !!(
    currentValue &&
    versioningApi.isValid(currentValue) &&
    versioningApi.matches(matchCurrentVersionStr, currentValue)
  );
}

function isExactVersion(
  versioning: string | undefined,
  versioningApi: VersioningApi,
  input: string,
): boolean {
  if (!versioningApi.isVersion(input)) {
    return false;
  }
  // semver-coerced coerces a range such as `<1.2.3` into the version `1.2.3`
  if ((versioning ?? allVersioning.defaultVersioning.id) === semverCoerced.id) {
    return versioningApi.isSingleVersion(input);
  }
  return true;
}

export class CurrentVersionMatcher extends Matcher {
  override matches(
    {
      versioning,
      lockedVersion,
      currentValue,
      currentVersion,
    }: PackageRuleInputConfig,
    { matchCurrentVersion }: PackageRule,
  ): boolean | null {
    if (isUndefined(matchCurrentVersion)) {
      return null;
    }
    const isUnconstrainedValue =
      !!lockedVersion && isNullOrUndefined(currentValue);
    const versioningApi = allVersioning.get(versioning);
    const matchCurrentVersionStr = matchCurrentVersion.toString();
    const matchCurrentVersionPred = getRegexPredicate(matchCurrentVersionStr);

    if (matchCurrentVersionPred) {
      const compareVersion = lockedVersion ?? currentVersion ?? currentValue;
      return (
        !isNullOrUndefined(compareVersion) &&
        matchCurrentVersionPred(compareVersion)
      );
    }
    if (isExactVersion(versioning, versioningApi, matchCurrentVersionStr)) {
      try {
        return (
          isUnconstrainedValue ||
          matchesCurrentValue(
            versioningApi,
            matchCurrentVersionStr,
            currentValue,
          )
        );
      } catch {
        return false;
      }
    }

    const compareVersion = versioningApi.isVersion(currentValue)
      ? currentValue // it's a version so we can match against it
      : (lockedVersion ?? currentVersion); // need to match against this currentVersion, if available
    if (isNullOrUndefined(compareVersion)) {
      return false;
    }
    if (versioningApi.isVersion(compareVersion)) {
      return versioningApi.matches(compareVersion, matchCurrentVersion);
    }
    logger.debug(
      { matchCurrentVersionStr, currentValue },
      'Could not find a version to compare',
    );
    return false;
  }
}
