import { isUndefined } from '@sindresorhus/is';
import semver from 'semver';
import { logger } from '../../../logger/index.ts';
import type { BranchStatus } from '../../../types/index.ts';
import { clone } from '../../../util/clone.ts';
import { parseJson } from '../../../util/common.ts';
import { getEnv } from '../../../util/env.ts';
import * as git from '../../../util/git/index.ts';
import type { VirtualBranch } from '../../../util/git/types.ts';
import { setBaseUrl } from '../../../util/http/gerrit.ts';
import { isConflict, isNotFound } from '../../../util/http/status.ts';
import { coerceObject } from '../../../util/object.ts';
import { regEx } from '../../../util/regex.ts';
import { toLongCommitSha } from '../../../util/schema-utils/git.ts';
import { ensureTrailingSlash } from '../../../util/url.ts';
import { hashBody } from '../pr-body.ts';
import type {
  BranchStatusConfig,
  CreatePRConfig,
  EnsureCommentConfig,
  EnsureCommentRemovalConfigByContent,
  EnsureCommentRemovalConfigByTopic,
  EnsureIssueConfig,
  EnsureIssueResult,
  FindPRConfig,
  Issue,
  MergePRConfig,
  PlatformParams,
  PlatformResult,
  Pr,
  RepoParams,
  RepoResult,
  UpdatePrConfig,
} from '../types.ts';
import { repoFingerprint } from '../util.ts';
import { smartTruncate } from '../utils/pr-body.ts';
import { readOnlyIssueBody } from '../utils/read-only-issue-body.ts';
import { client } from './client.ts';
import { GerritPrCache } from './pr-cache.ts';
import type {
  GerritAccountInfo,
  GerritChange,
  GerritLabelInfo,
  GerritLabels,
  GerritProjectInfo,
} from './schema.ts';
import { configureScm, pushForReview } from './scm.ts';
import {
  MAX_GERRIT_COMMENT_SIZE,
  REQUEST_DETAILS_FOR_PRS,
  TAG_PULL_REQUEST_BODY,
  convertGerritDateToISO,
  extractSourceBranch,
  getGerritRepoUrl,
  mapBranchStatusToLabel,
  mapGerritChangeToPr,
  prStateMatchesFilter,
} from './utils.ts';

export const id = 'gerrit';
export const experimental = true;

const defaults: {
  endpoint?: string;
} = {};

let config: {
  repository?: string;
  head?: string;
  config?: GerritProjectInfo;
  labels: GerritLabels;
  gerritUsername?: string;
} = {
  labels: {},
};

export function writeToConfig(newConfig: typeof config): void {
  config = { ...config, ...newConfig };
}

export async function initPlatform({
  endpoint,
  username,
  password,
}: PlatformParams): Promise<PlatformResult> {
  logger.debug(`initPlatform(${endpoint!}, ${username!})`);
  if (!endpoint) {
    throw new Error('Init: You must configure a Gerrit Server endpoint');
  }
  if (!(username && password)) {
    throw new Error(
      'Init: You must configure a Gerrit Server username/password',
    );
  }
  config.gerritUsername = username;
  defaults.endpoint = ensureTrailingSlash(endpoint);
  setBaseUrl(defaults.endpoint);

  let gerritVersion: string;
  try {
    const env = getEnv();
    /* v8 ignore if: experimental feature */
    if (env.RENOVATE_X_PLATFORM_VERSION) {
      gerritVersion = env.RENOVATE_X_PLATFORM_VERSION;
    } else {
      gerritVersion = await client.getGerritVersion({
        username,
        password,
      });
    }
  } catch (err) {
    logger.debug(
      { err },
      'Error authenticating with Gerrit. Check your credentials',
    );
    throw new Error('Init: Authentication failure');
  }

  logger.debug(`Gerrit version is: ${gerritVersion}`);
  // Example: 3.13.0-rc3-148-gb478dbbb57
  const parsed = semver.parse(gerritVersion);
  if (!parsed) {
    throw new Error(`Unable to parse Gerrit version: ${gerritVersion}`);
  }
  gerritVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  client.setGerritVersion(gerritVersion);

  const platformConfig: PlatformResult = {
    endpoint: defaults.endpoint,
  };
  return platformConfig;
}

/**
 * Get all state="ACTIVE" and type="CODE" repositories from gerrit
 */
export async function getRepos(): Promise<string[]> {
  logger.debug(`getRepos()`);
  return await client.getRepos();
}

/**
 * Clone repository to local directory
 * @param config
 */
export async function initRepo({
  repository,
  cloneSubmodules,
  cloneSubmodulesFilter,
  gitUrl,
}: RepoParams): Promise<RepoResult> {
  logger.debug(`initRepo(${repository}, ${gitUrl})`);
  const projectInfo = await client.getProjectInfo(repository);
  const branchInfo = await client.getBranchInfo(repository);

  config = {
    ...config,
    repository,
    head: branchInfo.revision,
    config: projectInfo,
    labels: coerceObject(projectInfo.labels),
  };

  // Abandon all changes voted with Code-Review -2
  // The GerritPrCache cannot be used here otherwise initializeCaches(), which is not called yet, would erase it later
  const rejectedChanges = await client.findChanges(repository, {
    branchName: '',
    state: 'open',
    label: '-2',
  });
  for (const change of rejectedChanges) {
    await client.abandonChange(
      change._number,
      'This change has been abandoned as it was voted with Code-Review -2.',
    );
    logger.info(
      `Abandoned change ${change._number} with Code-Review -2 in repository ${repository}`,
    );
  }

  // Collect open Gerrit changes to initialize as virtual branches.
  // This allows DefaultGitScm to treat them as regular Git branches.
  const openChanges = await client.findChanges(repository, {
    branchName: '',
    state: 'open',
    requestDetails: ['CURRENT_REVISION', 'COMMIT_FOOTERS'],
  });
  const virtualBranches: Record<string, VirtualBranch> = {};
  for (const change of openChanges) {
    const branchName = extractSourceBranch(change);
    if (!branchName) {
      continue;
    }
    const sha = toLongCommitSha(change.current_revision);
    const ref = change.revisions![sha].ref;
    virtualBranches[branchName] = { ref, sha };
  }

  const virtualBranchCount = Object.keys(virtualBranches).length;
  if (virtualBranchCount > 0) {
    logger.debug(
      `Will fetch ${virtualBranchCount} Gerrit changes as virtual branches`,
    );
  }

  const baseUrl = defaults.endpoint!;
  const url = getGerritRepoUrl(
    repository,
    baseUrl,
    gitUrl,
    config.gerritUsername!,
  );
  configureScm(repository, config.labels);
  await git.initRepo({
    url,
    cloneSubmodules,
    cloneSubmodulesFilter,
    virtualBranches,
  });

  const repoConfig: RepoResult = {
    defaultBranch: config.head!,
    isFork: false,
    repoFingerprint: repoFingerprint(repository, baseUrl),
  };
  return repoConfig;
}

export async function findPr(findPRConfig: FindPRConfig): Promise<Pr | null> {
  const prs = await GerritPrCache.getPrs(config.repository!);
  // Find matching PR from cache
  const cached = prs.find((pr) => {
    if (
      findPRConfig.branchName &&
      pr.sourceBranch !== findPRConfig.branchName
    ) {
      return false;
    }
    if (
      findPRConfig.targetBranch &&
      pr.targetBranch !== findPRConfig.targetBranch
    ) {
      return false;
    }
    if (findPRConfig.prTitle && pr.title !== findPRConfig.prTitle) {
      return false;
    }
    if (!prStateMatchesFilter(pr.state, findPRConfig.state)) {
      return false;
    }
    return true;
  });
  logger.trace(
    `findPr: using cached gerrit change ${cached?.number} for ${findPRConfig.branchName}`,
  );
  return cached ?? null;
}

export async function getPr(number: number): Promise<Pr | null> {
  const prs = await GerritPrCache.getPrs(config.repository!);
  let pr = prs.find((p) => p.number === number) ?? null;
  if (pr) {
    logger.trace(
      `getPr: using cached gerrit change ${pr.sourceBranch} for ${number}`,
    );
  } else {
    logger.debug(
      { number },
      'PR not found in cached PRs - trying to fetch directly',
    );
    try {
      const change = await client.getChange(number, REQUEST_DETAILS_FOR_PRS);
      pr = mapGerritChangeToPr(change);

      // Add to cache for further queries
      if (pr) {
        await GerritPrCache.setPr(config.repository!, pr);
      }
    } catch (err) {
      if (isNotFound(err)) {
        logger.debug({ number }, 'Change not found in Gerrit');
        return null;
      }
      throw err;
    }
  }

  return pr;
}

export async function updatePr(prConfig: UpdatePrConfig): Promise<void> {
  logger.debug(`updatePr(${prConfig.number}, ${prConfig.prTitle})`);
  const cached = await getPr(prConfig.number);
  if (!cached) {
    logger.warn(
      { number: prConfig.number },
      'updatePr: change not found in cache or Gerrit',
    );
    return;
  }

  const pr = clone(cached);
  let updated = false;

  // Only add message if the body has really changed
  const newBodyHash = prConfig.prBody ? hashBody(prConfig.prBody) : undefined;
  if (newBodyHash && newBodyHash !== pr.bodyStruct?.hash) {
    const updatedDate = await client.addMessage(
      prConfig.number,
      prConfig.prBody!,
      TAG_PULL_REQUEST_BODY,
    );
    pr.bodyStruct = {
      hash: newBodyHash,
    };
    pr.updatedAt = convertGerritDateToISO(updatedDate);
    updated = true;
  }
  await client.setHashtags(prConfig.number, {
    add: prConfig.addLabels,
    remove: prConfig.removeLabels,
  });
  if (prConfig.targetBranch) {
    const change = await client.moveChange(
      prConfig.number,
      prConfig.targetBranch,
    );
    pr.targetBranch = change.branch;
    pr.updatedAt = convertGerritDateToISO(change.updated);
    updated = true;
  }
  // TODO: support restoring change if prConfig.state === 'open'
  if (prConfig.state === 'closed') {
    const change = await client.abandonChange(prConfig.number);
    pr.state = 'closed';
    pr.updatedAt = convertGerritDateToISO(change.updated);
    updated = true;
  }

  if (updated) {
    logger.debug(
      `updatePr: updating gerrit change ${prConfig.number} in cache`,
    );
    await GerritPrCache.setPr(config.repository!, pr);
  }
}

export async function createPr(prConfig: CreatePRConfig): Promise<Pr | null> {
  logger.debug(
    `createPr(${prConfig.sourceBranch}, ${prConfig.prTitle}, ${
      prConfig.labels?.toString() ?? ''
    })`,
  );

  logger.debug(
    `Pushing commit to refs/for/${prConfig.targetBranch} to create Gerrit change`,
  );
  const pushResult = await pushForReview({
    sourceRef: prConfig.sourceBranch,
    targetBranch: prConfig.targetBranch,
    files: [],
    autoApprove: prConfig.platformPrOptions?.autoApprove,
    labels: prConfig.labels ?? undefined,
  });

  if (!pushResult) {
    throw new Error(
      `Failed to push commit to refs/for/${prConfig.targetBranch} to create Gerrit change`,
    );
  }

  const change = (
    await client.findChanges(config.repository!, {
      branchName: prConfig.sourceBranch,
      targetBranch: prConfig.targetBranch,
      state: 'open',
      singleChange: true,
      requestDetails: REQUEST_DETAILS_FOR_PRS,
    })
  ).pop();
  if (isUndefined(change)) {
    throw new Error(
      `Could not find the Gerrit change after pushing to refs/for/${prConfig.targetBranch}`,
    );
  }

  // Register the virtual branch now that the change exists and we have the ref.
  const sha = toLongCommitSha(change.current_revision);
  const ref = change.revisions![sha].ref;
  await git.setVirtualBranch(prConfig.sourceBranch, ref, sha);

  const updatedDate = await client.addMessage(
    change._number,
    prConfig.prBody,
    TAG_PULL_REQUEST_BODY,
  );

  const pr = mapGerritChangeToPr(change, {
    sourceBranch: prConfig.sourceBranch,
    prBody: prConfig.prBody,
  })!;
  pr.updatedAt = convertGerritDateToISO(updatedDate);
  logger.debug(`createPr: saving gerrit change ${pr.number} to cache`);
  await GerritPrCache.setPr(config.repository!, pr);

  return pr;
}

export async function getBranchPr(
  branchName: string,
  targetBranch?: string,
): Promise<Pr | null> {
  const prs = await GerritPrCache.getPrs(config.repository!);
  const cachedPrs = prs.filter((pr) => {
    if (pr.sourceBranch !== branchName) {
      return false;
    }
    if (pr.state !== 'open') {
      return false;
    }
    return true;
  });
  let result: Pr | undefined;
  if (targetBranch) {
    const found = cachedPrs.find((pr) => pr.targetBranch === targetBranch);
    if (found) {
      result = found;
    }
  }
  result ??= cachedPrs[0];
  logger.trace(
    `getBranchPr: using cached gerrit change ${result?.number} for ${branchName}`,
  );
  return result ?? null;
}

export async function getPrList(): Promise<Pr[]> {
  const cached = await GerritPrCache.getPrs(config.repository!);
  logger.debug(`getPrList: using ${cached.length} cached changes`);
  return cached;
}

export async function mergePr(mergeConfig: MergePRConfig): Promise<boolean> {
  logger.debug(
    `mergePr(${mergeConfig.id}, ${mergeConfig.branchName!}, ${mergeConfig.strategy!})`,
  );

  let change: GerritChange;
  try {
    change = await client.submitChange(mergeConfig.id);
    if (change.status !== 'MERGED') {
      return false;
    }
  } catch (err) {
    if (isConflict(err)) {
      logger.warn(
        { err },
        "Can't submit the change, because the submit rule doesn't allow it.",
      );
      return false;
    }
    throw err;
  }

  const cached = await getPr(mergeConfig.id);
  if (cached) {
    const pr = clone(cached);
    pr.state = 'merged';
    pr.updatedAt = convertGerritDateToISO(change.updated);
    logger.debug(`mergePr: updating gerrit change ${mergeConfig.id} in cache`);
    await GerritPrCache.setPr(config.repository!, pr);
  } else {
    logger.warn(
      { number: mergeConfig.id },
      'mergePr: merged change but could not update PR cache',
    );
  }

  return true;
}

/**
 * BranchStatus for Gerrit assumes that the branchName refers to a change.
 * @param branchName
 */
export async function getBranchStatus(
  branchName: string,
): Promise<BranchStatus> {
  logger.debug(`getBranchStatus(${branchName})`);
  const change = (
    await client.findChanges(config.repository!, {
      state: 'open',
      branchName,
      singleChange: true,
      requestDetails: ['LABELS', 'SUBMITTABLE', 'CHECK'],
    })
  ).pop();
  if (change) {
    const hasProblems = change.problems && change.problems.length > 0;
    if (hasProblems) {
      return 'red';
    }
    const hasLabelRejectedByAnotherAccountOrBlocking = Object.values(
      coerceObject(change.labels),
    ).some(
      (label) =>
        isRejectedByAnotherAccount(label, change.owner) ||
        label.blocking === true,
    );
    if (hasLabelRejectedByAnotherAccountOrBlocking) {
      return 'red';
    }
    // v8 ignore else -- TODO: add test #40625
    if (change.submittable) {
      return 'green';
    }
  }
  return 'yellow';
}

function isRejectedByAnotherAccount(
  label: GerritLabelInfo,
  owner: GerritAccountInfo,
): boolean {
  return (
    label.rejected !== undefined &&
    label.rejected._account_id !== owner._account_id
  );
}

/**
 * check the gerrit-change for the presence of the corresponding "$context" Gerrit label if configured,
 *  return 'yellow' if not configured or not set
 * @param branchName
 * @param context renovate/stability-days || ...
 */
export async function getBranchStatusCheck(
  branchName: string,
  context: string,
): Promise<BranchStatus | null> {
  const labelConfig = config.labels[context];
  if (labelConfig) {
    const change = (
      await client.findChanges(config.repository!, {
        branchName,
        state: 'open',
        singleChange: true,
        requestDetails: ['LABELS'],
      })
    ).pop();
    // v8 ignore else -- TODO: add test #40625
    if (change) {
      const label = change.labels![context];
      // v8 ignore else -- TODO: add test #40625
      if (label) {
        // Check for rejected or blocking first, as a label could have both rejected and approved
        if (label.rejected || label.blocking) {
          return 'red';
        }
        // v8 ignore else -- TODO: add test #40625
        if (label.approved) {
          return 'green';
        }
      }
    }
  }
  return 'yellow';
}

/**
 * Apply the branch state $context to the corresponding gerrit label (if available)
 * context === "renovate/stability-days" / "renovate/merge-confidence" and state === "green"/...
 * @param branchStatusConfig
 */
export async function setBranchStatus(
  branchStatusConfig: BranchStatusConfig,
): Promise<void> {
  const label = config.labels[branchStatusConfig.context];
  const labelValue =
    label && mapBranchStatusToLabel(branchStatusConfig.state, label);
  if (branchStatusConfig.context && labelValue) {
    const change = (
      await client.findChanges(config.repository!, {
        branchName: branchStatusConfig.branchName,
        state: 'open',
        singleChange: true,
        requestDetails: ['LABELS'],
      })
    ).pop();

    const labelKey = branchStatusConfig.context;
    if (!change?.labels || !Object.hasOwn(change.labels, labelKey)) {
      return;
    }

    await client.setLabel(change._number, labelKey, labelValue);
  }
}

export async function getRawFile(
  fileName: string,
  repoName?: string,
  branchOrTag?: string,
): Promise<string | null> {
  const repo = repoName ?? config.repository;
  if (!repo) {
    logger.debug('No repo so cannot getRawFile');
    return null;
  }
  // v8 ignore next -- TODO: add test #40625
  let branch = branchOrTag;
  if (repo === config.repository) {
    branch ??= config.head;
  }
  branch ??= 'HEAD';
  const result = await client.getFile(repo, branch, fileName);
  return result;
}

export async function getJsonFile(
  fileName: string,
  repoName?: string,
  branchOrTag?: string,
): Promise<any> {
  const raw = await getRawFile(fileName, repoName, branchOrTag);
  return parseJson(raw, fileName);
}

export async function addReviewers(
  number: number,
  reviewers: string[],
): Promise<void> {
  await client.addReviewers(number, reviewers);
}

/**
 * add "CC" (only one possible)
 */
export async function addAssignees(
  number: number,
  assignees: string[],
): Promise<void> {
  // v8 ignore else -- TODO: add test #40625
  if (assignees.length) {
    // v8 ignore else -- TODO: add test #40625
    if (assignees.length > 1) {
      logger.debug(
        `addAssignees(${number}, ${assignees.toString()}) called with more then one assignee! Gerrit only supports one assignee! Using the first from list.`,
      );
    }
    await client.addAssignee(number, assignees[0]);
  }
}

export async function ensureComment(
  ensureComment: EnsureCommentConfig,
): Promise<boolean> {
  logger.debug(
    `ensureComment(${ensureComment.number}, ${ensureComment.topic!}, ${
      ensureComment.content
    })`,
  );
  await client.addMessageIfNotAlreadyExists(
    ensureComment.number,
    ensureComment.content,
    ensureComment.topic ?? undefined,
  );
  return true;
}

export function massageMarkdown(prBody: string, rebaseLabel: string): string {
  return (
    smartTruncate(readOnlyIssueBody(prBody), maxBodyLength())
      .replace('Branch creation', 'Change creation')
      .replace(
        'close this Pull Request unmerged',
        'abandon or vote this change with Code-Review -2',
      )
      .replace(
        'Close this PR',
        'Abandon or vote this change with Code-Review -2',
      )
      .replace(
        'you tick the rebase/retry checkbox',
        `you add the _${rebaseLabel}_ hashtag to this change`,
      )
      .replace(
        'checking the rebase/retry box above',
        `adding the _${rebaseLabel}_ hashtag to this change`,
      )
      .replace(regEx(/\b(?:Pull Request|PR)/g), 'change')
      // Remove HTML tags not supported in Gerrit markdown
      .replace(regEx(/<\/?summary>/g), '**')
      .replace(regEx(/<\/?(?:details|blockquote)>/g), '')
      .replace(regEx(`\n---\n\n.*?<!-- rebase-check -->.*?\n`), '')
      .replace(regEx(/<!--renovate-(?:debug|config-hash):.*?-->/g), '')
      // Remove zero-width-space not supported in Gerrit markdown
      .replace(regEx(/&#8203;/g), '')
  );
}

export function maxBodyLength(): number {
  return MAX_GERRIT_COMMENT_SIZE;
}

export async function deleteLabel(
  number: number,
  label: string,
): Promise<void> {
  await client.setHashtags(number, { remove: [label] });
}

export function ensureCommentRemoval(
  _ensureCommentRemoval:
    EnsureCommentRemovalConfigByTopic | EnsureCommentRemovalConfigByContent,
): Promise<void> {
  return Promise.resolve();
}

export function ensureIssueClosing(_title: string): Promise<void> {
  return Promise.resolve();
}

export function ensureIssue(
  _issueConfig: EnsureIssueConfig,
): Promise<EnsureIssueResult | null> {
  return Promise.resolve(null);
}

export function findIssue(_title: string): Promise<Issue | null> {
  return Promise.resolve(null);
}

export function getIssueList(): Promise<Issue[]> {
  return Promise.resolve([]);
}
