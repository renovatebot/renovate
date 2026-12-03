import type { SkipReason } from '../../types/skip-reason.ts';
import { regEx } from '../../util/regex.ts';
import { api as apkVersioning } from '../versioning/apk/index.ts';

const apkPackageSpecRegex = regEx(
  /^(?<name>[a-zA-Z0-9][\w.+-]*)(?:@(?<repositoryTag>[\w.-]+))?(?:(?<operator>[<>=~]+)(?<version>.+))?$/,
);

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

function bareVersionWhenPinned(constraint: string, version: string): string {
  return apkVersioning.isSingleVersion(constraint) ? version : constraint;
}

function parseApkPackageSpecWithPattern(
  spec: string,
  pattern: RegExp,
  localRepositoryTags?: ReadonlySet<string>,
): ApkPackageSpec | null {
  const groups = pattern.exec(spec)?.groups;
  if (!groups) {
    return null;
  }

  const { name: depName, operator, version } = groups;
  const repositoryTag = groups.repositoryTag ?? groups.suffixTag ?? null;
  if (repositoryTag && localRepositoryTags?.has(repositoryTag)) {
    return { kind: 'skip', depName, skipReason: 'local-dependency' };
  }
  if (!operator) {
    return { kind: 'skip', depName, skipReason: 'unspecified-version' };
  }
  if (version.includes('$')) {
    return { kind: 'skip', depName, skipReason: 'contains-variable' };
  }

  const constraint = operator + version;
  if (!apkVersioning.isValid(constraint)) {
    return { kind: 'skip', depName, skipReason: 'unsupported-version' };
  }

  const currentValue = bareVersionWhenPinned(constraint, version);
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

export function parseApkPackageSpec(
  spec: string,
  localRepositoryTags?: ReadonlySet<string>,
): ApkPackageSpec | null {
  return parseApkPackageSpecWithPattern(
    spec,
    apkPackageSpecRegex,
    localRepositoryTags,
  );
}

export function parseApkPackageSpecWithSuffixTag(
  spec: string,
  localRepositoryTags?: ReadonlySet<string>,
): ApkPackageSpec | null {
  return parseApkPackageSpecWithPattern(
    spec,
    apkPackageSpecWithSuffixTagRegex,
    localRepositoryTags,
  );
}
