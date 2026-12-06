import type { DateTime } from 'luxon';
import type { MergeStrategy } from '../../config/types.ts';
import type { BranchStatus, HostRule } from '../../types/index.ts';
import type { CommitFilesConfig } from '../../util/git/types.ts';
import type { LongCommitSha } from '../../util/schema-utils/git.ts';
import type { GithubVulnerabilityAlert } from './github/schema.ts';
export type VulnerabilityAlert = GithubVulnerabilityAlert;

export interface PlatformParams {
  dryRun?: string;
  endpoint?: string;
  token?: string;
  username?: string;
  password?: string;
  gitAuthor?: string;
}

export interface PlatformResult {
  endpoint: string;
  renovateUsername?: string;
  token?: string;
  gitAuthor?: string;
  /*
   * return these only if _additional_ rules/hosts are required
   */
  hostRules?: HostRule[];
}

export interface RepoResult {
  defaultBranch: string;
  isFork: boolean;
  repoFingerprint: string;
}

export type GitUrlOption = 'default' | 'ssh' | 'endpoint';

export interface RepoParams {
  repository: string;
  gitUrl?: GitUrlOption;
  forkCreation?: boolean;
  forkOrg?: string;
  forkToken?: string;
  forkProcessing?: 'enabled' | 'disabled';
  renovateUsername?: string;
  cloneSubmodules?: boolean;
  cloneSubmodulesFilter?: string[];
  /** Azure only: work item type to use when creating issues. */
  azureWorkItemType?: string;
}

export interface RepoConfigParams {
  /** Azure only: work item type to use when creating issues. */
  azureWorkItemType?: string;
}

export interface PrDebugData {
  createdInVer: string;
  updatedInVer: string;
  targetBranch: string;
  labels?: string[];
}

export interface PrBodyStruct {
  hash: string;
  rawConfigHash?: string;
  rebaseRequested?: boolean;
  debugData?: PrDebugData;
}

/**
 *
 */
export interface Pr {
  bodyStruct?: PrBodyStruct;
  sourceBranch: string;
  cannotMergeReason?: string; // for reflecting platform policies which may prevent merging
  createdAt?: string;
  closedAt?: string;
  hasAssignees?: boolean;
  labels?: string[];
  number: number;
  reviewers?: string[];
  sha?: LongCommitSha;
  sourceRepo?: string;
  state: string;
  targetBranch?: string;
  title: string;
  /** Only set by Gerrit platform for now */
  updatedAt?: string;
  isDraft?: boolean;
}

/**
 * TODO: Proper typing
 */
export interface Issue {
  body?: string;
  number?: number;
  state?: string;
  title?: string;
  createdAt?: string;
  lastModified?: string;
}
export interface PlatformPrOptions {
  autoApprove?: boolean;
  automergeCommitMessage?: string;
  automergeStrategy?: MergeStrategy;
  azureWorkItemId?: number;
  bbUseDefaultReviewers?: boolean;
  bbAutoResolvePrTasks?: boolean;
  gitLabIgnoreApprovals?: boolean;
  usePlatformAutomerge?: boolean;
  forkModeDisallowMaintainerEdits?: boolean;
}

export interface CreatePRConfig {
  sourceBranch: string;
  targetBranch: string;
  prTitle: string;
  prBody: string;
  labels?: string[] | null;
  platformPrOptions?: PlatformPrOptions;
  draftPR?: boolean;
  milestone?: number;
}
export interface UpdatePrConfig {
  number: number;
  platformPrOptions?: PlatformPrOptions;
  prTitle: string;
  prBody?: string;
  state?: 'open' | 'closed';
  targetBranch?: string;

  /**
   * This field allows for label management and is designed to
   * accommodate the different label update methods on various platforms.
   *
   * - For Gitea, labels are updated by replacing the entire labels array.
   * - In the case of GitHub and GitLab, specific endpoints exist
   *   for adding and removing labels.
   */
  labels?: string[] | null;

  /**
   * Specifies an array of labels to be added.
   * @see {@link labels}
   */
  addLabels?: string[] | null;

  /**
   * Specifies an array of labels to be removed.
   * @see {@link labels}
   */
  removeLabels?: string[] | null;
}
export interface ReattemptPlatformAutomergeConfig {
  number: number;
  platformPrOptions?: PlatformPrOptions;
  /** Commit SHA Renovate just pushed to the PR branch. */
  sha?: string;
}
export interface CancelPlatformAutomergeConfig {
  number: number;
  /** Expected platform login. On GitHub, include [bot] for app accounts. */
  enabledBy: string;
}
export interface EnsureIssueConfig {
  title: string;
  reuseTitle?: string;
  body: string;
  labels?: string[];
  once?: boolean;
  shouldReOpen?: boolean;
  confidential?: boolean;
  shouldPin?: boolean;
}
export interface StatusCheckConfig {
  context: string;
  description: string;
  state: BranchStatus;
  url?: string;
}
export interface BranchStatusConfig extends StatusCheckConfig {
  branchName: string;
}
export interface FindPRConfig {
  branchName: string;
  prTitle?: string | null;
  state?: 'open' | 'closed' | '!open' | 'all';
  refreshCache?: boolean;
  targetBranch?: string | null;
  includeOtherAuthors?: boolean;
}
export interface MergePRConfig {
  branchName?: string;
  id: number;
  strategy?: MergeStrategy;
}
export interface EnsureCommentConfig {
  number: number;
  topic: string | null;
  content: string;
}

export interface EnsureCommentRemovalConfigByTopic {
  type: 'by-topic';
  number: number;
  topic: string;
}
export interface EnsureCommentRemovalConfigByContent {
  type: 'by-content';
  number: number;
  content: string;
}
export type EnsureCommentRemovalConfig =
  EnsureCommentRemovalConfigByTopic | EnsureCommentRemovalConfigByContent;

export type EnsureIssueResult = 'updated' | 'created';

export type RepoSortMethod =
  | 'alpha'
  | 'created'
  | 'created_at'
  | 'updated'
  | 'updated_at'
  | 'size'
  | 'id'
  | null;

export type SortMethod = 'asc' | 'desc' | null;
export interface AutodiscoverConfig {
  topics?: string[];
  sort?: RepoSortMethod;
  order?: SortMethod;
  includeMirrors?: boolean;
  namespaces?: string[];
  projects?: string[];
}

export interface FileOwnerRule {
  usernames: string[];
  pattern: string;
  score: number;
  match: (path: string) => boolean;
}

/**
 * Optional feature flags a platform declares about itself, so that generic code does not have to
 * test for platform ids.
 *
 * Every flag is optional and falls back to the default documented on it, so a platform only
 * declares the flags where it differs from the norm. Read the active platform's flags through the
 * helpers in `lib/modules/platform/capabilities.ts` rather than through `platform.capabilities`:
 * they apply the defaults, and they are importable from `lib/util/*`, which cannot import the
 * platform API without creating an import cycle.
 */
export interface PlatformCapabilities {
  /**
   * Whether Renovate owns the checkout it works in, meaning it clones the repository, creates and
   * pushes branches, and opens pull requests against a remote.
   *
   * `false` for `local`, which runs against a working directory the user already has on disk: there
   * is nothing to clone, no branch to push and no pull request to open, and Renovate must not
   * delete files it did not create.
   *
   * @defaultValue `true`
   */
  git?: boolean;

  /**
   * Whether the platform renders extended markdown in issue and pull request bodies, in particular
   * HTML comments and task list checkboxes.
   *
   * Renovate hides state such as the onboarding config hash in an HTML comment, and offers the
   * rebase checkbox, only when this is `true`.
   *
   * @defaultValue `false`
   */
  htmlComments?: boolean;
}

/**
 * The interface a platform module implements and `api.ts` registers.
 *
 * Members which the shared defaults in `defaults.ts` cover are optional here:
 * consumers see them as required via {@link Platform}.
 */
export interface PlatformModule {
  /**
   * Whether this is an experimental Platform.
   *
   * Experimental features might be changed or even removed at any time.
   */
  experimental?: true;

  /**
   * Feature flags describing what this platform supports, for the flags where it differs from the
   * defaults documented on {@link PlatformCapabilities}.
   */
  capabilities?: PlatformCapabilities;
  /** Applies options read from the repository config after `initRepo`. */
  applyRepoConfig?(config: RepoConfigParams): void;
  findIssue(title: string): Promise<Issue | null>;
  getIssueList(): Promise<Issue[]>;
  getIssue?(number: number, memCache?: boolean): Promise<Issue | null>;
  getVulnerabilityAlerts?(): Promise<VulnerabilityAlert[]>;
  getRawFile(
    fileName: string,
    repoName?: string,
    branchOrTag?: string,
  ): Promise<string | null>;
  getJsonFile(
    fileName: string,
    repoName?: string,
    branchOrTag?: string,
  ): Promise<any>;
  initRepo(config: RepoParams): Promise<RepoResult>;
  getPrList(): Promise<Pr[]>;
  ensureIssueClosing(title: string): Promise<void>;
  ensureIssue(
    issueConfig: EnsureIssueConfig,
  ): Promise<EnsureIssueResult | null>;
  massageMarkdown(
    prBody: string,
    /**
     * Useful for suggesting the use of rebase label when there is no better
     * way, e.g. for Gerrit.
     */
    rebaseLabel?: string,
  ): string;
  updatePr(prConfig: UpdatePrConfig): Promise<void>;
  mergePr(config: MergePRConfig): Promise<boolean>;
  addReviewers(number: number, reviewers: string[]): Promise<void>;
  addAssignees(number: number, assignees: string[]): Promise<void>;
  createPr(prConfig: CreatePRConfig): Promise<Pr | null>;
  getRepos(config?: AutodiscoverConfig): Promise<string[]>;
  getBranchForceRebase?(branchName: string): Promise<boolean>;
  /**
   * Returns true if the given branch is protected by a merge queue (GitHub)
   * or a merge train (GitLab), so PRs targeting it must be merged through
   * the queue. `mergePr` is then expected to add the PR to the queue instead
   * of merging it directly.
   *
   * Platforms where the feature is configured per repository rather than
   * per branch may ignore the branch name.
   */
  isBranchMergeQueueEnabled?(branchName: string): Promise<boolean>;
  /**
   * Returns true if the PR is currently waiting in a merge queue, so it must
   * not be enqueued or modified again.
   */
  isPrInMergeQueue?(number: number): Promise<boolean>;
  deleteLabel(number: number, label: string): Promise<void>;
  setBranchStatus(branchStatusConfig: BranchStatusConfig): Promise<void>;
  getBranchStatusCheck(
    branchName: string,
    context: string,
  ): Promise<BranchStatus | null>;
  ensureCommentRemoval(
    ensureCommentRemoval:
      EnsureCommentRemovalConfigByTopic | EnsureCommentRemovalConfigByContent,
  ): Promise<void>;
  ensureComment(ensureComment: EnsureCommentConfig): Promise<boolean>;
  getPr(number: number, refreshCache?: boolean): Promise<Pr | null>;
  findPr(findPRConfig: FindPRConfig): Promise<Pr | null>;
  refreshPr?(number: number): Promise<void>;
  reattemptPlatformAutomerge?(
    prConfig: ReattemptPlatformAutomergeConfig,
  ): Promise<void>;
  /**
   * Cancels platform auto-merge for the expected actor without scheduling restoration.
   * Returns true if disabled at the response, false for another actor or unconfirmed state.
   * Does not confirm the PR is open or prevent queued merges or re-enablement.
   * Propagates request failures.
   */
  cancelPlatformAutomerge?(
    prConfig: CancelPlatformAutomergeConfig,
  ): Promise<boolean>;
  getBranchStatus(
    branchName: string,
    internalChecksAsSuccess: boolean,
  ): Promise<BranchStatus>;

  /**
   * Get the PR for a given branch.
   *
   * @param branchName The source branch name
   * @param targetBranch Optional target branch to prioritize when multiple PRs exist for the
   *   same source branch.
   *
   *   This does not restrict results to PRs targeting this branch. Instead, if
   *   more than one PR matches the given source branch, the one whose target
   *   branch matches `targetBranch` will be preferred.
   *
   *   Only used by Azure and Gerrit platforms currently.
   * @returns The PR object if found, otherwise null.
   */
  getBranchPr(branchName: string, targetBranch?: string): Promise<Pr | null>;
  tryReuseAutoclosedPr?(pr: Pr, newTitle: string): Promise<Pr | null>;
  initPlatform(config: PlatformParams): Promise<PlatformResult>;
  filterUnavailableUsers?(users: string[]): Promise<string[]>;
  expandGroupMembers?(reviewersOrAssignees: string[]): Promise<string[]>;
  extractRulesFromCodeOwnersLines?(cleanedLines: string[]): FileOwnerRule[];

  maxBodyLength(): number;
  labelCharLimit?(): number;
}

/**
 * The {@link PlatformModule} members which `setPlatformApi` fills in from
 * `platformDefaults` when the selected platform does not implement them.
 *
 * The remaining optional members stay optional because consumers use their
 * absence as a capability flag rather than as "do nothing".
 */
export type PlatformDefaultedMethod =
  | 'applyRepoConfig'
  | 'getIssue'
  | 'getVulnerabilityAlerts'
  | 'getBranchForceRebase'
  | 'refreshPr'
  | 'expandGroupMembers'
  | 'filterUnavailableUsers'
  | 'labelCharLimit'
  | 'extractRulesFromCodeOwnersLines';

/**
 * The platform as consumers see it: the selected module with the defaults
 * applied, so the defaulted members can be called unconditionally.
 */
export type Platform = PlatformModule &
  Required<Pick<PlatformModule, PlatformDefaultedMethod>>;

export interface PlatformScm {
  isBranchBehindBase(branchName: string, baseBranch: string): Promise<boolean>;
  isBranchModified(branchName: string, baseBranch: string): Promise<boolean>;
  isBranchConflicted(baseBranch: string, branch: string): Promise<boolean>;
  branchExists(branchName: string): Promise<boolean>;
  getBranchCommit(branchName: string): Promise<LongCommitSha | null>;
  getBranchUpdateDate(branchName: string): Promise<DateTime | null>;
  getAllBranchUpdateDates(): Promise<Record<string, DateTime>>;
  deleteBranch(branchName: string): Promise<void>;
  commitAndPush(commitConfig: CommitFilesConfig): Promise<LongCommitSha | null>;
  getFileList(): Promise<string[]>;
  checkoutBranch(branchName: string): Promise<LongCommitSha | null>;
  mergeToLocal(branchName: string): Promise<void>;
  mergeAndPush(branchName: string): Promise<void>;
  syncForkWithUpstream?(baseBranch: string): Promise<void>;
}
