import type { Attributes, SpanKind, SpanOptions } from '@opentelemetry/api';
import type { ATTR_CODE_FUNCTION_NAME } from '@opentelemetry/semantic-conventions';
import type { RenovateSplit } from '../config/types.ts';
import type { PlatformId } from '../constants/index.ts';
import type { BunyanRecord } from '../logger/types.ts';
import type { PackageFile } from '../modules/manager/types.ts';
import type { BranchCache } from '../util/cache/repository/types.ts';
import type { GitOperationType } from '../util/git/types.ts';
import type { ProcessStatus } from '../workers/repository/result.ts';
import type { ChangeLogPlatform } from '../workers/repository/update/pr/changelog/types.ts';

export type RenovateSpanOptions = {
  attributes?: RenovateSpanAttributes;
} & SpanOptions;

export type RenovateSpanAttributes = {
  [ATTR_RENOVATE_SPLIT]?: RenovateSplit;
  [ATTR_VCS_GIT_OPERATION_TYPE]?: GitOperationType;
  [ATTR_CODE_FUNCTION_NAME]?: string;
  [ATTR_RENOVATE_DATASOURCE]?: string;
  [ATTR_RENOVATE_REGISTRY_URL]?: string;
  [ATTR_RENOVATE_PACKAGE_NAME]?: string;
  [ATTR_RENOVATE_DEP_NAME]?: string;
  [ATTR_RENOVATE_CHANGELOG_PLATFORM]?: ChangeLogPlatform | undefined;
} & Attributes;

/**
 * The instrumentation parameters.
 */
export interface SpanParameters {
  /**
   * The name of the span
   */
  name: string;

  /**
   * Attributes which should be added to the span
   */
  attributes?: RenovateSpanAttributes | undefined;

  /**
   * Should this span be added to the root span or to the current active span
   */
  ignoreParentSpan?: boolean;

  /**
   * Type of span this represents. Default: SpanKind.Internal
   */
  kind?: SpanKind;
}

export interface Report {
  renovateVersion: string;
  /** ISO timestamp of when the Renovate run started */
  startedAt?: string;
  /** ISO timestamp of when the Renovate run finished */
  finishedAt?: string;
  problems: BunyanRecord[];
  repositories: Record<string, RepoReport>;
}

interface RepoReport {
  /** ISO timestamp of when processing of the repository started */
  startedAt?: string;
  /** ISO timestamp of when processing of the repository finished */
  finishedAt?: string;
  problems: BunyanRecord[];
  branches: Partial<BranchCache>[];
  packageFiles: Record<string, PackageFile[]>;
  libYearsWithStatus?: LibYearsWithStatus;
  /**
   * The platform type of the repository (ex: `github`, `gitlab`).
   */
  platform?: PlatformId;
  /**
   * The default branch name of the repository.
   */
  defaultBranch?: string;
  /**
   * The issue number of the Dependency Dashboard, or `null` if none exists.
   */
  dependencyDashboardIssue?: number | null;
  /**
   * Path to the repository's Renovate config file (ex: `.github/renovate.json5`).
   * Omitted when the repository has no in-repo config file.
   */
  configFileName?: string;
  /**
   * The repository's processing status (ex: `onboarding`, `onboarded`, `activated`).
   */
  status?: ProcessStatus;
  /**
   * The number of the open (unmerged) onboarding PR, or `null` if none exists.
   */
  onboardingPrNumber?: number | null;
}

export interface LibYearsWithStatus {
  libYears: LibYears;
  dependencyStatus: DependencyStatus;
}

export interface LibYears {
  total: number;
  managers: Record<string, number>;
}

export interface DependencyStatus {
  outdated: number;
  total: number;
}

export const ATTR_RENOVATE_SPLIT = 'renovate.split';

/**
 * The name of a Renovate datasource (ex: `github-tags`, `npm`, `docker`, etc).
 */
export const ATTR_RENOVATE_DATASOURCE = 'renovate.datasource';

/**
 * The registry URL of a registry URL as might be used with a datasource and package name.
 */
export const ATTR_RENOVATE_REGISTRY_URL = 'renovate.registryUrl';

/**
 * The package name of a package.
 *
 * @link https://docs.renovatebot.com/faq/#what-is-the-difference-between-depname-and-packagename
 */
export const ATTR_RENOVATE_PACKAGE_NAME = 'renovate.packageName';

/**
 * The "pretty" name of a dependency.
 *
 * @link https://docs.renovatebot.com/faq/#what-is-the-difference-between-depname-and-packagename
 */
export const ATTR_RENOVATE_DEP_NAME = 'renovate.depName';

/**
 * The platform hosting a changelog source (ex: `github`, `gitlab`).
 */
export const ATTR_RENOVATE_CHANGELOG_PLATFORM = 'renovate.changelog.platform';

/**
 * the Git Version Control System (VCS)'s Operation Type
 *
 * @see GitOperationType
 * @see https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/
 *
 */
export const ATTR_VCS_GIT_OPERATION_TYPE = 'vcs.git.operation.type';

/**
 * the Git Version Control System (VCS)'s subcommand
 *
 * @see https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/
 * */
export const ATTR_VCS_GIT_SUBCOMMAND = 'vcs.git.subcommand';
