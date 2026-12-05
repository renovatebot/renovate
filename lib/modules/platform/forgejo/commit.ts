import { z } from 'zod/v4';
import { logger } from '../../../logger/index.ts';
import { formatCommitMessage } from '../../../util/git/commit-trailers.ts';
import * as git from '../../../util/git/index.ts';
import type {
  CommitFileDiff,
  CommitFilesConfig,
  CommitResult,
} from '../../../util/git/types.ts';
import { GitTreeMode } from '../../../util/git/types.ts';
import type { ForgejoHttp } from '../../../util/http/forgejo.ts';
import type { LongCommitSha } from '../../../util/schema-utils/git.ts';
import { toLongCommitSha } from '../../../util/schema-utils/git.ts';
import {
  incCountValue,
  incLimitedValue,
} from '../../../workers/global/limits.ts';
import { API_PATH } from '../gitea/utils.ts';
import type { ChangeFileOperation } from './types.ts';

const NullMode = '000000';

const ChangeFilesResponse = z.object({
  commit: z.object({ sha: z.string() }),
});

function isRegularFileMode(mode: string): boolean {
  return mode === GitTreeMode.RegularFile;
}

/**
 * Converts a local diff into contents API operations, or returns `null` when
 * the contents API cannot express the change.
 */
export async function toChangeFileOperations(
  diff: CommitFileDiff[],
): Promise<ChangeFileOperation[] | null> {
  const operations: ChangeFileOperation[] = [];
  for (const file of diff) {
    const { path, status, oldMode, newMode, oldSha, newSha } = file;
    if (status === 'D' && isRegularFileMode(oldMode)) {
      operations.push({ operation: 'delete', path, sha: oldSha });
      continue;
    }

    if (status === 'A' && oldMode === NullMode && isRegularFileMode(newMode)) {
      const contents = await git.getBlobContents(newSha);
      operations.push({
        operation: 'create',
        path,
        content: contents.toString('base64'),
      });
      continue;
    }

    if (
      status === 'M' &&
      isRegularFileMode(oldMode) &&
      isRegularFileMode(newMode)
    ) {
      const contents = await git.getBlobContents(newSha);
      operations.push({
        operation: 'update',
        path,
        content: contents.toString('base64'),
        sha: oldSha,
      });
      continue;
    }

    // executable bits, symlinks, submodules and type changes need git
    logger.debug(
      { path, status, oldMode, newMode },
      'Platform-native commit: file change not supported by Forgejo contents API',
    );
    return null;
  }
  return operations;
}

async function createRemoteCommit(
  http: ForgejoHttp,
  repository: string,
  baseBranch: string,
  { branchName, message, trailers }: CommitFilesConfig,
  files: ChangeFileOperation[],
): Promise<LongCommitSha | null> {
  try {
    const res = await http.postJson(
      `${API_PATH}/repos/${repository}/contents`,
      {
        body: {
          branch: baseBranch,
          new_branch: branchName,
          force_overwrite_new_branch: true,
          message: formatCommitMessage(message, trailers),
          files,
        },
      },
      ChangeFilesResponse,
    );
    incLimitedValue('Commits');
    incCountValue('HourlyCommits');
    return toLongCommitSha(res.body.commit.sha);
  } catch (err) {
    logger.debug(
      { branchName, err },
      'Platform-native commit: Forgejo contents API request failed',
    );
    return null;
  }
}

async function getOperations(
  baseBranch: string,
  branchName: string,
  { parentCommitSha, commitSha }: CommitResult,
): Promise<ChangeFileOperation[] | null> {
  // The contents API always commits on top of the base branch head.
  if (git.getBranchCommit(baseBranch) !== parentCommitSha) {
    logger.debug(
      { branchName, baseBranch, parentCommitSha },
      'Platform-native commit: local commit is not based on the base branch head',
    );
    return null;
  }

  const diff = await git.diffCommitFiles(parentCommitSha, commitSha);
  if (diff.length === 0) {
    logger.debug(
      { branchName },
      'Platform-native commit: no changed files between commits',
    );
    return null;
  }
  return await toChangeFileOperations(diff);
}

/**
 * Commits files with the Forgejo contents API, which creates one commit on
 * top of the base branch and force-updates `branchName` to it.
 * Falls back to a git push when the change can not be expressed by the API.
 */
export async function commitFiles(
  http: ForgejoHttp,
  repository: string,
  config: CommitFilesConfig,
): Promise<LongCommitSha | null> {
  const { baseBranch, branchName, files } = config;
  if (!baseBranch) {
    logger.debug(
      { branchName },
      'Platform-native commit: no base branch to commit on top of',
    );
    return await git.commitFiles(config);
  }

  const commitResult = await git.prepareCommit(config);
  if (!commitResult) {
    logger.debug(
      { branchName, files: files.map(({ path }) => path) },
      'Platform-native commit: unable to prepare for commit',
    );
    return null;
  }

  const operations = await getOperations(baseBranch, branchName, commitResult);
  let remoteCommitSha: LongCommitSha | null = null;
  if (operations) {
    remoteCommitSha = await createRemoteCommit(
      http,
      repository,
      baseBranch,
      config,
      operations,
    );
  }

  if (!remoteCommitSha) {
    logger.debug({ branchName }, 'Platform-native commit: falling back to git');
    return await git.commitFiles(config);
  }

  // Replace locally created branch with the remotely created one
  await git.resetToCommit(commitResult.parentCommitSha);
  return await git.fetchBranch(branchName);
}
