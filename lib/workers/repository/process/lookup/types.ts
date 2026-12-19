import type {
  RenovateConfig,
  ValidationMessage,
} from '../../../../config/types.ts';
import type { DatasourceName } from '../../../../datasource-list.generated.ts';
import type {
  LookupUpdate,
  RangeConfig,
} from '../../../../modules/manager/types.ts';
import type { SkipReason } from '../../../../types/index.ts';
import type { MergeConfidence } from '../../../../util/merge-confidence/types.ts';
import type { Timestamp } from '../../../../util/timestamp.ts';

export interface FilterConfig {
  allowedVersions?: string;
  depName?: string;
  followTag?: string;
  ignoreDeprecated?: boolean;
  ignoreUnstable?: boolean;
  maxMajorIncrement?: number;
  respectLatest?: boolean;
  updatePinnedDependencies?: boolean;
  versioning?: string;
}

export interface RollbackConfig {
  currentValue?: string;
  packageName: string;
  depName?: string;
  packageFile?: string;
  versioning?: string;
  datasource: string;
}

export interface LookupUpdateConfig
  extends RollbackConfig, FilterConfig, RangeConfig, RenovateConfig {
  currentVersion?: string;
  /** @see ExtractedPackageRule.minimumReleaseAgeExtracted */
  minimumReleaseAgeExtracted?: string | null;
  /** Whether the dependency should only be updated in the lockfile. */
  isLockfileOnly?: boolean;

  digestOneAndOnly?: boolean;
  /**
   * The digest for this dependency is managed externally (for instance in a lockfile) instead of alongside the package file's version,
   * so Renovate must not pin the digest inline.
   *
   * As this is due to the package ecossytem/manager in use, this shouldn't be overridable by `packageRules`
   */
  digestManagedExternally?: boolean;
  /**
   * The manager can't write a digest into this dependency, so Renovate must not pin one.
   *
   * As this is due to the manager in use, this shouldn't be overridable by `packageRules`
   */
  digestPinningUnsupported?: boolean;
  rollbackPrs?: boolean;
  currentDigest?: string;
  lockedVersion?: string;
  isVulnerabilityAlert?: boolean;
  datasource: string;
  packageName: string;
  minimumConfidence?: MergeConfidence | undefined;
  replacementName?: string;
  replacementNameTemplate?: string;
  replacementVersion?: string;
  replacementVersionTemplate?: string;
  extractVersion?: string;
  vulnerabilityFixVersion?: string;
  vulnerabilityFixStrategy?: string;
  abandonmentThreshold?: string;
}

export interface UpdateResult {
  sourceDirectory?: string;
  changelogContent?: string;
  changelogUrl?: string;
  dependencyUrl?: string;
  homepage?: string;
  deprecationMessage?: string;
  sourceUrl?: string | null;
  currentCompatibility?: string;
  currentVersion?: string;
  isSingleVersion?: boolean;
  lookupName?: string;
  skipReason?: SkipReason;
  registryUrl?: string;
  effectiveDatasource?: DatasourceName;
  fixedVersion?: string;
  updates: LookupUpdate[];
  warnings: ValidationMessage[];
  /** True when the lookup failed with an error that only fails this dependency. */
  lookupFailed?: boolean;
  versioning?: string;
  currentVersionAgeInDays?: number;
  currentVersionTimestamp?: Timestamp;
  /** Timestamp of the newest version matching the current value, or null for an unversioned value. */
  currentValueTimestamp?: Timestamp | null;
  vulnerabilityFixVersion?: string;
  vulnerabilityFixStrategy?: string;
  mostRecentTimestamp?: Timestamp | null;
  isAbandoned?: boolean;
}
