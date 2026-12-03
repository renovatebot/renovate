import type { SkipReason } from '../../types/skip-reason.ts';
import { regEx } from '../../util/regex.ts';
import { api as apkVersioning } from '../versioning/apk/index.ts';

/**
 * An apk package spec, for example `bash`, `bash=5.2.37-r2`, `bash>5.2`,
 * or `nodejs@edge=22.13.1-r0`.
 *
 * apk builds the constraint operator from its characters, so they may appear
 * in any order and may repeat. See the apk versioning module.
 *
 * `@repo` before the operator pins the package to a tagged repository.
 * It is part of the spec, not the name.
 */
const apkPackageSpecRegex = regEx(
  /^(?<name>[a-zA-Z0-9][\w.+-]*)(?:@(?<repositoryTag>[\w.-]+))?(?:(?<operator>[<>=~]+)(?<version>.+))?$/,
);

/**
 * The same spec, plus `@repo` after the version (`libpcap=1.9.1-r0@local`).
 * The version cannot contain `@`, so the trailing tag stays out of it.
 */
const apkPackageSpecWithSuffixTagRegex = regEx(
  /^(?<name>[a-zA-Z0-9][\w.+-]*)(?:@(?<repositoryTag>[\w.-]+))?(?:(?<operator>[<>=~]+)(?<version>[^@]+))?(?:@(?<suffixTag>[\w.-]+))?$/,
);

type ApkSpecSkipReason = Extract<
  SkipReason,
  | 'unspecified-version'
  | 'contains-variable'
  | 'unsupported-version'
  | 'local-dependency'
>;

interface ApkPackageSpecOptions {
  /**
   * Read `@repo` after the version as a repository tag.
   * When omitted, that text stays part of the version, as in `apk add`.
   */
  suffixRepositoryTag?: boolean;
  /** Repository tags that name a file path. A spec that uses one is local. */
  fileTags?: ReadonlySet<string>;
}

interface SkippedApkPackageSpec {
  kind: 'skip';
  depName: string;
  skipReason: ApkSpecSkipReason;
}

interface VersionedApkPackageSpec {
  kind: 'versioned';
  depName: string;
  currentValue: string;
  replaceString: string;
  autoReplaceStringTemplate: string;
  repositoryTag: string | null;
}

type ApkPackageSpec = SkippedApkPackageSpec | VersionedApkPackageSpec;

export function parseApkPackageSpec(
  spec: string,
  options: ApkPackageSpecOptions = {},
): ApkPackageSpec | null {
  const pattern = options.suffixRepositoryTag
    ? apkPackageSpecWithSuffixTagRegex
    : apkPackageSpecRegex;
  const groups = pattern.exec(spec)?.groups;
  if (!groups) {
    return null;
  }

  const { name: depName, operator, version } = groups;
  const repositoryTag = groups.repositoryTag ?? groups.suffixTag ?? null;
  if (repositoryTag && options.fileTags?.has(repositoryTag)) {
    return { kind: 'skip', depName, skipReason: 'local-dependency' };
  }
  if (!operator) {
    // Nothing to update until the spec constrains the version.
    return { kind: 'skip', depName, skipReason: 'unspecified-version' };
  }
  if (version.includes('$')) {
    return { kind: 'skip', depName, skipReason: 'contains-variable' };
  }

  // Rejects an unparseable version, and the `><` identity hash operator.
  const constraint = operator + version;
  if (!apkVersioning.isValid(constraint)) {
    return { kind: 'skip', depName, skipReason: 'unsupported-version' };
  }

  // An exact pin reads better as a plain version, so `=` stays in the
  // replace string rather than in the value we report.
  const currentValue = apkVersioning.isSingleVersion(constraint)
    ? version
    : constraint;
  const valueEnd = spec.indexOf(constraint) + constraint.length;
  const valuePrefix = spec.slice(0, valueEnd - currentValue.length);
  const tagSuffix = spec.slice(valueEnd);
  return {
    kind: 'versioned',
    depName,
    currentValue,
    replaceString: spec,
    autoReplaceStringTemplate: `${valuePrefix}{{{newValue}}}${tagSuffix}`,
    repositoryTag,
  };
}
