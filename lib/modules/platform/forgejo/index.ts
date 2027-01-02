import semver from 'semver';
import { logger } from '../../../logger/index.ts';
import * as git from '../../../util/git/index.ts';
import type {
  CommitFilesConfig,
  CommitResult,
} from '../../../util/git/types.ts';
import { ForgejoHttp, setBaseUrl } from '../../../util/http/forgejo.ts';
import type { LongCommitSha } from '../../../util/schema-utils/git.ts';
import { createPlatform } from '../gitea/index.ts';
import type { RepoParams, RepoResult } from '../types.ts';
import { pushCommitFiles as pushCommitFilesWithApi } from './commit.ts';

export const id = 'forgejo';

export const forgejoHttp = new ForgejoHttp();

let platformVersion = '0.0.0';
let repository: string | undefined;

function logDetectedVersion(version: string): void {
  platformVersion = version;
  logger.debug(`Forgejo version: ${version}`);
}

function checkNativeAutomerge(version: string): string | null {
  // Only Forgejo v10.0.0+ supports delete_branch_after_merge.
  // Codeberg uses git versioning like `11.0.1-99-c504062+gitea-1.22.0` so allow any version >= 10.0.0-0.
  if (semver.gte(version, '10.0.0-0')) {
    return null;
  }
  return `Forgejo-native automerge: not supported on this version of Forgejo. Use 10.0.0 or newer.`;
}

const { platform, resetPlatform: resetGiteaPlatform } = createPlatform({
  id,
  defaultEndpoint: 'https://code.forgejo.org/',
  http: forgejoHttp,
  setBaseUrl,
  logDetectedVersion,
  checkNativeAutomerge,
});

export function resetPlatform(): void {
  resetGiteaPlatform();
  platformVersion = '0.0.0';
  repository = undefined;
}

export async function initRepo(params: RepoParams): Promise<RepoResult> {
  repository = undefined;
  const result = await platform.initRepo(params);
  repository = params.repository;
  return result;
}

function supportsPlatformCommit(version: string): boolean {
  // Only Forgejo v16.0.0+ supports `force_overwrite_new_branch` on the contents API.
  return semver.gte(version, '16.0.0-0');
}

/**
 * Pushes a commit created by `git.prepareCommit()` with the Forgejo contents API
 * when the instance supports it, otherwise with git.
 */
export async function pushCommitFiles(
  config: CommitFilesConfig,
  commitResult: CommitResult,
): Promise<LongCommitSha | null> {
  if (!supportsPlatformCommit(platformVersion)) {
    logger.debug(
      { version: platformVersion },
      'Platform-native commit: not supported on this version of Forgejo. Use 16.0.0 or newer.',
    );
    return await git.pushPreparedCommit(config, commitResult);
  }
  if (!repository) {
    return await git.pushPreparedCommit(config, commitResult);
  }
  return await pushCommitFilesWithApi(
    forgejoHttp,
    repository,
    config,
    commitResult,
  );
}

/* oxlint-disable typescript/unbound-method */
export const {
  addAssignees,
  addReviewers,
  createPr,
  deleteLabel,
  ensureComment,
  ensureCommentRemoval,
  ensureIssue,
  ensureIssueClosing,
  findIssue,
  findPr,
  getBranchPr,
  getBranchStatus,
  getBranchStatusCheck,
  getIssue,
  getRawFile,
  getJsonFile,
  getIssueList,
  getPr,
  massageMarkdown,
  maxBodyLength,
  getPrList,
  getRepos,
  initPlatform,
  mergePr,
  setBranchStatus,
  updatePr,
} = platform;
