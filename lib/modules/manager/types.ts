import type { ReleaseType } from 'semver';
import type {
  MatchStringsStrategy,
  MinimumReleaseAgeBehaviour,
  PackageRule,
  RepoToolSettingsOptions,
  UpdateType,
  ValidationMessage,
  VulnerabilityAlertSource,
} from '../../config/types.ts';
import type { Category } from '../../constants/index.ts';
import type {
  MaybePromise,
  ModuleApi,
  Nullish,
  RangeStrategy,
  SkipReason,
  StageName,
} from '../../types/index.ts';
import type {
  AdditionalConstraintName,
  ConstraintName,
  ToolName,
} from '../../util/exec/types.ts';
import type { FileChange } from '../../util/git/types.ts';
import type { MergeConfidence } from '../../util/merge-confidence/types.ts';
import type { Timestamp } from '../../util/timestamp.ts';
import type { RegistryStrategy } from '../datasource/index.ts';
import type { CustomExtractConfig } from './custom/types.ts';

export interface ManagerData<T> {
  managerData?: T;
}

export interface ExtractConfig
  extends CustomExtractConfig, Pick<ToolConstraintsConfig, 'constraints'> {
  registryAliases?: Record<string, string>;
  npmrc?: string;
  npmrcMerge?: boolean;
  skipInstalls?: boolean | null;
  repository?: string;
  currentDigest?: string;
  newDigest?: string | null;
  /**
   * Whether vulnerability remediation is active for this repository, regardless
   * of where the vulnerability data comes from.
   *
   * Managers may use this to surface dependencies which are useless for routine
   * updates, but which a vulnerability fix needs to be able to match, e.g.
   * transitive dependencies which only exist in a lock file.
   */
  hasVulnerabilityAlertsRules?: boolean;
}

/**
 * The part of a manager config that `resolveToolConstraint()` reads. Managers
 * must not read these properties directly (enforced by the
 * `renovate/prefer-resolve-tool-constraint` lint rule), so that user config, a
 * value derived from the updated files and the extracted constraints are always
 * applied in the same order.
 */
export interface ToolConstraintsConfig {
  /**
   * Constraints as configured by the user, so they always win over anything a
   * manager derives itself.
   */
  constraints?: Partial<Record<ConstraintName, string>> | null;
  /**
   * Constraints collected during extraction, merged over all upgrades of the
   * branch. They describe the package files as they were on the base branch, so
   * they are a fallback for a manager that cannot derive the constraint from
   * the files it is called with.
   */
  extractedConstraints?: Partial<Record<ConstraintName, string>> | null;
  /**
   * Tool versions which other managers, like `mise`, share for the directory of
   * the package files, see {@link SharedConstraintsScope}. They are the versions
   * a version manager installs, so they win over a range which the package
   * files only require, if they are within it.
   */
  sharedConstraints?: Partial<Record<ConstraintName, string>> | null;
}

export interface UpdateArtifactsConfig extends ToolConstraintsConfig {
  isLockFileMaintenance?: boolean;
  composerIgnorePlatformReqs?: string[];
  goGetDirs?: string[];
  currentValue?: string;
  minimumReleaseAgeBehaviour?: MinimumReleaseAgeBehaviour;
  postUpdateOptions?: string[];
  ignorePlugins?: boolean;
  ignoreScripts?: boolean;
  updateType?: UpdateType;
  newValue?: string;
  newVersion?: string;
  newMajor?: number;
  registryAliases?: Record<string, string>;
  registryUrls?: string[] | null;
  skipArtifactsUpdate?: boolean;
  lockFiles?: string[];
  toolSettings?: RepoToolSettingsOptions;
  minimumReleaseAge?: Nullish<string>;
  /** @see ExtractedPackageRule.minimumReleaseAgeExtracted */
  minimumReleaseAgeExtracted?: Nullish<string>;
  /**
   * The `minimumReleaseAge` of the repository and manager config, before `packageRules` apply.
   *
   * Package managers apply a minimum release age to every package they resolve, so Renovate passes them this value instead of a `minimumReleaseAge` from `packageRules`.
   */
  minimumReleaseAgeRepository?: Nullish<string>;
  /** The lower bound for the minimum release age which Renovate passes to the package manager. */
  minimumReleaseAgePackageManager?: Nullish<string>;
  minimumReleaseAgePackageManagerSync?: boolean;
  /** Extracted package files of the repository, grouped by manager. */
  packageFiles?: Record<string, PackageFile[]>;
  packageFileContents?: Record<string, string>;
  baseBranch?: string;
  branchName?: string;
  /** True when the update starts from the existing branch rather than the base branch. */
  reuseExistingBranch?: boolean;
  /** All upgrades of the branch, including those of other managers and package files. */
  upgrades?: Upgrade[];
}

export interface RangeConfig<T = unknown> extends ManagerData<T> {
  currentValue?: string;
  depName?: string;
  depType?: string;
  manager?: string;
  rangeStrategy?: RangeStrategy;
}

export interface PackageFileContent<T = unknown> extends ManagerData<T> {
  autoReplaceStringTemplate?: string;
  extractedConstraints?: Partial<Record<ConstraintName, string>>;
  /**
   * Set by the manager to share constraints with the package files of other managers, see {@link SharedConstraintsScope}.
   */
  sharedConstraintsScope?: SharedConstraintsScope;
  /**
   * Any specific overrides for the versioning for the `AdditionalConstraintName`s.
   */
  constraintsVersioning?: Partial<Record<AdditionalConstraintName, string>>;
  datasource?: string;
  registryUrls?: string[];
  additionalRegistryUrls?: string[];
  deps: PackageDependency<T>[];
  lockFiles?: string[];
  packageFileVersion?: string;
  skipInstalls?: boolean | null;
  matchStrings?: string[];
  matchStringsStrategy?: MatchStringsStrategy;
  fileFormat?: string;
  /**
   * Rules from the package manager's own configuration, applied after the `packageRules` of the repository.
   *
   * Managers use them to set `minimumReleaseAgeExtracted` per dependency.
   */
  packageRules?: ExtractedPackageRule[];
}

/**
 * A `packageRules` entry which a manager builds from the package manager's own configuration.
 *
 * A rule which sets a duration must match on `matchDatasources`, so that it does not apply to lock file maintenance, which has no datasource unless the package file sets one.
 */
export interface ExtractedPackageRule extends Pick<
  PackageRule,
  Extract<keyof PackageRule, `match${string}`>
> {
  /**
   * The minimum release age configured in the package manager's own configuration, as a duration like `3 days` or an ISO 8601 date, or `null` for packages it excludes.
   *
   * A date counts as the time elapsed since that date, so that the age stays correct when Renovate reuses a cached extract result.
   * Renovate uses the larger of this and `minimumReleaseAge`.
   */
  minimumReleaseAgeExtracted: string | null;
}

export interface PackageFile<T = unknown> extends PackageFileContent<T> {
  packageFile: string;
}

/** the package file content of a manager with `supportsNpmrc`, the only kind carrying an `npmrc` */
export interface NpmrcPackageFileContent<
  T = unknown,
> extends PackageFileContent<T> {
  npmrc?: string;
}

export interface NpmrcPackageFile<
  T = unknown,
> extends NpmrcPackageFileContent<T> {
  packageFile: string;
}

export interface LookupUpdate {
  bucket?: string;
  branchName?: string;
  commitMessageAction?: string;
  isBump?: boolean;
  isLockfileUpdate?: boolean;
  isPin?: boolean;
  isPinDigest?: boolean;
  isRange?: boolean;
  isRollback?: boolean;
  isReplacement?: boolean;
  isSingleVersion?: boolean;
  isVulnerabilityAlert?: boolean;
  newDigest?: string | null;
  newMajor?: number;
  newMinor?: number;
  newPatch?: number;
  newName?: string;
  newNameSanitized?: string;
  newValue?: string;
  semanticCommitType?: string;
  pendingChecks?: boolean;
  pendingVersions?: string[];
  newVersion?: string;
  updateType?: UpdateType;
  /**
   *  where this is set?
   * @deprecated Never set?
   */
  updateTypes?: UpdateType[];
  isBreaking?: boolean;
  mergeConfidenceLevel?: MergeConfidence | undefined;
  userStrings?: Record<string, string>;
  checksumUrl?: string;
  downloadUrl?: string;
  releaseTimestamp?: Timestamp;
  newVersionAgeInDays?: number;
  registryUrl?: string;
  libYears?: number;

  version?: string;
  /**
   * Whether the package registry has attestation information for the given update.
   *
   * Renovate does NOT validate the attestation, only determine whether the field is present and set to a value.
   */
  hasAttestation?: boolean;

  prBodyNotes?: string[];
}

/**
 * @property {string} depName - Display name of the package. See #16012
 * @property {string} packageName - The name of the package, used in comparisons. depName is used as fallback if this is not set. See #16012
 */
export interface PackageDependency<
  T = unknown,
  DepType extends string = string,
> extends ManagerData<T> {
  currentValue?: string | null;
  currentDigest?: string;
  depName?: string;
  depType?: DepType;
  fileReplacePosition?: number;
  sharedVariableName?: string;
  lineNumber?: number;
  packageName?: string;
  target?: string;
  versioning?: string;
  dataType?: string;
  enabled?: boolean;
  bumpVersion?: ReleaseType;
  npmPackageAlias?: boolean;
  packageFileVersion?: string;
  gitRef?: boolean;
  sourceUrl?: string | null;
  pinDigests?: boolean;
  currentRawValue?: string;
  /**
   * Restrict extracted dependencies to a version range.
   *
   * Managers can use this for native selectors which are not Renovate
   * version ranges but still describe a set of compatible versions.
   */
  allowedVersions?: string;
  /** Whether unstable releases should be excluded from update candidates. */
  ignoreUnstable?: boolean;
  /** True when the dependency should only be updated in the lockfile, and the source file should remain untouched. */
  isLockfileOnly?: boolean;
  major?: { enabled?: boolean };
  prettyDepType?: string;
  newValue?: string;
  warnings?: ValidationMessage[];
  /** True when the lookup failed with an error that only fails this dependency. */
  lookupFailed?: boolean;
  commitMessageTopic?: string;
  currentDigestShort?: string;
  datasource?: string;
  deprecationMessage?: string;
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
  fixedVersion?: string;
  currentVersion?: string;
  currentVersionTimestamp?: string;
  lockedVersion?: string;
  propSource?: string;
  registryUrls?: string[] | null;
  rangeStrategy?: RangeStrategy;
  skipReason?: SkipReason;
  skipStage?: StageName;
  sourceLine?: number;
  newVersion?: string;
  updates?: LookupUpdate[];
  replaceString?: string;
  autoReplaceStringTemplate?: string;
  editFile?: string;
  separateMinorPatch?: boolean;
  extractVersion?: string;
  versionCompatibility?: string;
  isInternal?: boolean;
  variableName?: string;
  indentation?: string;

  /**
   * override data source's default strategy.
   */
  registryStrategy?: RegistryStrategy;

  /** Whether `packageName` is a Go package path rather than a module path, so the `go` datasource looks it up in the module that provides it. */
  isGoPackagePath?: boolean;

  mostRecentTimestamp?: Timestamp;
  isAbandoned?: boolean;
  extractedConstraints?: Partial<Record<ConstraintName, string>>;
  /**
   * Any specific overrides for the versioning for the `AdditionalConstraintName`s, for this dependency alone.
   */
  constraintsVersioning?: Partial<Record<AdditionalConstraintName, string>>;
  /**
   * Whether the package registry has attestation information for the given update.
   *
   * Renovate does NOT validate the attestation, only determine whether the field is present and set to a value.
   */
  hasAttestation?: boolean;
}

export interface Upgrade<
  T = unknown,
  DepType extends string = string,
> extends PackageDependency<T, DepType> {
  automerge?: boolean;
  workspace?: string;
  isLockfileUpdate?: boolean;
  currentRawValue?: any;
  depGroup?: string;
  lockFiles?: string[];
  manager?: string;
  name?: string;
  newDigest?: string | null;
  newFrom?: string;
  newMajor?: number;
  newName?: string;
  newValue?: string;
  packageFile?: string;
  rangeStrategy?: RangeStrategy;
  newVersion?: string;
  updateType?: UpdateType;
  version?: string;
  isLockFileMaintenance?: boolean;
  minimumReleaseAge?: string | null;
  minimumReleaseAgeBuffer?: string | null;
  /** @see ExtractedPackageRule.minimumReleaseAgeExtracted */
  minimumReleaseAgeExtracted?: string | null;
  /** @see UpdateArtifactsConfig.minimumReleaseAgeRepository */
  minimumReleaseAgeRepository?: string | null;
  /** @see UpdateArtifactsConfig.minimumReleaseAgePackageManager */
  minimumReleaseAgePackageManager?: string | null;
  minimumReleaseAgePackageManagerSync?: boolean;
  releaseTimestamp?: Timestamp;
  isRemediation?: boolean;
  isVulnerabilityAlert?: boolean;
  vulnerabilitySeverity?: string;
  registryUrls?: string[] | null;
  currentVersion?: string;
  replaceString?: string;
  replacementApproach?: 'replace' | 'alias';
}

export interface ArtifactNotice {
  file: string;
  message: string;
}

export interface ArtifactError {
  fileName?: string;
  stderr?: string;
}

export type UpdateArtifactsResult =
  | {
      file?: FileChange;
      notice?: ArtifactNotice;
      artifactError?: undefined;
    }
  | {
      file?: undefined;
      notice?: undefined;
      artifactError?: ArtifactError;
    };

export interface UpdateArtifact<T = unknown> {
  packageFileName: string;
  updatedDeps: Upgrade<T>[];
  newPackageFileContent: string;
  /** Updated lockfile content that is not yet present on disk. */
  newLockFileContent?: string;
  config: UpdateArtifactsConfig;
}

/**
 * Input of the `updateLockFile()` skeleton shared by lock file managers.
 */
export interface UpdateLockFileConfig {
  /** The lock file which the update regenerates. */
  lockFileName: string;

  /**
   * Content of the lock file before the update, null when it did not exist.
   * Pass a Buffer for lock files which may be binary, the new content is then
   * compared and returned as bytes as well.
   */
  existingLockFileContent: string | Buffer | null;

  /** Package file to rewrite before the update runs. */
  packageFile?: { path: string; contents: string };

  /** Whether to delete the lock file first, i.e. for lock file maintenance. */
  deleteLockFile?: boolean;

  /** Runs the package manager command which regenerates the lock file. */
  run: () => Promise<unknown>;
}

export interface UpdateDependencyConfig<T = unknown> {
  fileContent: string;
  packageFile: string;
  upgrade: Upgrade<T>;
}

export interface UpdateDependencyResult {
  content: string;
  /**
   * The update was also applied outside the package file, e.g. to the checkout on disk, so the package file counts as updated and `updateArtifacts()` runs for it even if `content` is unchanged.
   */
  updatedOutOfBand?: boolean;
}

export interface BumpPackageVersionResult {
  bumpedContent: string | null;
}

export interface UpdateLockedConfig {
  packageFile: string;
  packageFileContent?: string;
  lockFile: string;
  lockFileContent?: string;
  depName: string;
  currentVersion: string;
  newVersion: string;
  allowParentUpdates?: boolean;
  allowHigherOrRemoved?: boolean;
}

export interface UpdateLockedResult {
  status: 'unsupported' | 'updated' | 'already-updated' | 'update-failed';
  files?: Record<string, string>;
}

export interface GlobalManagerConfig {
  npmrc?: string;
  npmrcMerge?: boolean;
}

export interface DepTypeMetadata {
  /**
   * The raw depType set on a given PackageDependency
   *
   * @see PackageDependency
   */
  depType: string;
  /**
   * An alternate name for the `depType`, derived from the Manager's `prettyDepType` used.
   *
   * For instance, `optionalDependencies` may have a `prettyDepType` of `optionalDependency`
   *
   * Not supported by all Managers.
   * */
  prettyDepType?: string;
  /** Human-readable description of what this depType represents */
  description: string;
}

/**
 * A constraint which a package file shares, see {@link SharedConstraintsScope}.
 */
export interface SharedConstraint {
  /** The dependency which sets the constraint, a branch which updates it uses its new value */
  depName: string;
  /** The constraint, or `null` if the tool has a version which is no constraint, like the Rust channel `stable`, so that it hides the constraint of a parent directory */
  value: string | null;
}

/**
 * The constraints which a package file shares with the package files of other managers, and the directory tree in which they apply.
 */
export interface SharedConstraintsScope {
  /** The directory, relative to the repository root, whose package files and subdirectories the constraints apply to */
  directory: string;
  /** Decides between package files of the manager in the same directory, the higher one wins */
  precedence: number;
  /** The shared constraints, which unlike `extractedConstraints` do not apply to the package file itself */
  constraints: Partial<Record<ConstraintName, SharedConstraint>>;
}

/**
 * The constraints which a package file of a manager shares, see {@link SharedConstraintsScope}.
 */
export interface SharedConstraints extends SharedConstraintsScope {
  manager: string;
  packageFile: string;
}

/**
 * `true` when supported, or the version range of the package manager that supports it, e.g. `>=11.10.0`.
 */
export type MinimumReleaseAgeToolCapability = boolean | string;

export interface MinimumReleaseAgeToolSupport {
  /** Renovate passes the repository or manager `minimumReleaseAge` to the package manager, e.g. npm `--before`, `POETRY_SOLVER_MIN_RELEASE_AGE` */
  passesMinimumReleaseAge?: MinimumReleaseAgeToolCapability;
  /** Renovate reads the package manager's own minimum release age setting */
  readsConfiguredAge?: MinimumReleaseAgeToolCapability;
  /** The package manager enforces the minimum release age during lock file maintenance */
  enforcedInLockFile?: MinimumReleaseAgeToolCapability;
  /** Renovate excludes the fixed versions of security updates from the package manager's minimum release age, with `toolSettings.minimumReleaseAgeExcludeSecurityUpdates` */
  excludesSecurityUpdates?: MinimumReleaseAgeToolCapability;
  /** Markdown note */
  note?: string;
}

/** How the package managers of a manager handle `minimumReleaseAge`, used for docs. A missing field means "not supported". */
export type MinimumReleaseAgeSupport = Partial<
  Record<ToolName, MinimumReleaseAgeToolSupport>
>;

export interface LockFileMaintenanceSupport {
  /** The lock files which lock file maintenance updates, listed in the docs. */
  fileNames: string[];
  /**
   * Whether Renovate delegates to external command(s)/package manager to perform lock file maintenance.
   * A `string` value is a Markdown note describing the nuance of the support, e.g. when it's partial
   * or conditional, instead of a plain `true`/`false`.
   */
  delegatedToPackageManager: boolean | string;
  /**
   * Whether extraction lists in `lockFiles` every lock file which lock file maintenance of the package file updates, so Renovate creates no lock file maintenance update for a package file without `lockFiles`.
   */
  extractListsLockFiles?: boolean;
}

export interface ManagerApiBase extends ModuleApi {
  defaultConfig: Record<string, unknown>;

  categories?: Category[];
  knownDepTypes?: readonly DepTypeMetadata[];
  /** Markdown note about dynamically generated depTypes not covered by `knownDepTypes` */
  supportsDynamicDepTypesNote?: string;
  /** How the package managers used by this manager handle `minimumReleaseAge`, used for docs */
  minimumReleaseAgeSupport?: MinimumReleaseAgeSupport;
  /** Whether the package files carry an `npmrc` resolved from the repository `.npmrc` and the config, see `NpmrcPackageFile` */
  supportsNpmrc?: boolean;
  /** Lock file maintenance support of the manager; a manager without it does not support lock file maintenance. */
  lockFileMaintenanceSupport?: LockFileMaintenanceSupport;
  supersedesManagers?: string[];
  supportedDatasources: string[];

  /**
   * Whether Renovate can perform a Vulnerability Alerts' remediation for a transitive dependency.
   *
   * This most likely happens using `lockfile-only` updates.
   */
  supportsTransitiveRemediation?: Partial<
    Record<VulnerabilityAlertSource, true>
  >;

  bumpPackageVersion?(
    content: string,
    currentValue: string,
    bumpVersion: ReleaseType,
    packageFile: string,
  ): MaybePromise<BumpPackageVersionResult>;

  detectGlobalConfig?(): MaybePromise<GlobalManagerConfig>;

  extractAllPackageFiles?(
    config: ExtractConfig,
    files: string[],
  ): MaybePromise<PackageFile[] | null>;

  extractPackageFile?(
    content: string,
    packageFile?: string,
    config?: ExtractConfig,
  ): MaybePromise<PackageFileContent | null>;

  getRangeStrategy?(config: RangeConfig): RangeStrategy;

  /**
   * Whether the package manager enforces the minimum release age itself when regenerating the lock file for lock file maintenance.
   */
  enforcesMinimumReleaseAge?(
    config: UpdateArtifactsConfig,
  ): MaybePromise<boolean>;

  updateArtifacts?(
    updateArtifact: UpdateArtifact,
  ): MaybePromise<UpdateArtifactsResult[] | null>;

  updateDependency?(
    updateDependencyConfig: UpdateDependencyConfig,
  ): MaybePromise<string | UpdateDependencyResult | null>;

  updateLockedDependency?(
    config: UpdateLockedConfig,
  ): MaybePromise<UpdateLockedResult>;
}

export type ManagerApi = ManagerApiBase &
  // this ensures at compile time that only a manager with supportsNpmrc=true returns package files carrying an `npmrc`
  (
    | {
        supportsNpmrc: true;
        extractAllPackageFiles?(
          config: ExtractConfig,
          files: string[],
        ): MaybePromise<NpmrcPackageFile[] | null>;
        extractPackageFile?(
          content: string,
          packageFile?: string,
          config?: ExtractConfig,
        ): MaybePromise<NpmrcPackageFileContent | null>;
      }
    | {
        supportsNpmrc?: false;
        extractAllPackageFiles?(
          config: ExtractConfig,
          files: string[],
        ): MaybePromise<(PackageFile & { npmrc?: never })[] | null>;
        extractPackageFile?(
          content: string,
          packageFile?: string,
          config?: ExtractConfig,
        ): MaybePromise<(PackageFileContent & { npmrc?: never }) | null>;
      }
  );

// TODO: name and properties used by npm manager
export interface PostUpdateConfig<T = unknown>
  extends Record<string, any>, ManagerData<T> {
  // TODO: remove null
  constraints?: Partial<Record<ConstraintName, string>> | null;
  updatedPackageFiles?: FileChange[];
  postUpdateOptions?: string[];
  skipArtifactsUpdate?: boolean;
  skipInstalls?: boolean | null;
  ignoreScripts?: boolean;

  packageFile?: string;

  upgrades: Upgrade<T>[];
  npmLock?: string;
  yarnLock?: string;
  branchName: string;
  reuseExistingBranch?: boolean;
  toolSettings?: RepoToolSettingsOptions;

  minimumReleaseAge?: Nullish<string>;
  isLockFileMaintenance?: boolean;
}
