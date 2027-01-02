import { isNullOrUndefined } from '@sindresorhus/is';
import { glob } from 'glob';
import type { DateTime } from 'luxon';
import { logger } from '../../../logger/index.ts';
import { rawExec } from '../../../util/exec/common.ts';
import { getChildEnv } from '../../../util/exec/utils.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import type { LongCommitSha } from '../../../util/schema-utils/git.ts';
import type { PlatformScm, PreparedCommit } from '../types.ts';

let fileList: string[] | undefined;
export class LocalFs implements PlatformScm {
  isBranchBehindBase(
    _branchName: string,
    _baseBranch: string,
  ): Promise<boolean> {
    return Promise.resolve(false);
  }
  isBranchAncestorOfBase(
    _branchName: string,
    _baseBranch: string,
  ): Promise<boolean> {
    return Promise.resolve(false);
  }
  isBranchModified(_branchName: string, _baseBranch: string): Promise<boolean> {
    return Promise.resolve(false);
  }
  isBranchConflicted(_baseBranch: string, _branch: string): Promise<boolean> {
    return Promise.resolve(false);
  }
  branchExists(_branchName: string): Promise<boolean> {
    return Promise.resolve(true);
  }
  getBranchCommit(_branchName: string): Promise<LongCommitSha | null> {
    return Promise.resolve(null);
  }
  getBranchUpdateDate(_branchName: string): Promise<DateTime | null> {
    return Promise.resolve(null);
  }
  getAllBranchUpdateDates(): Promise<Record<string, DateTime>> {
    return Promise.resolve({});
  }
  deleteBranch(_branchName: string): Promise<void> {
    return Promise.resolve();
  }
  prepareCommit(
    _commitConfig: CommitFilesConfig,
  ): Promise<PreparedCommit | null> {
    return Promise.resolve(null);
  }
  commitAndPush(
    _commitConfig: CommitFilesConfig,
  ): Promise<LongCommitSha | null> {
    return Promise.resolve(null);
  }

  async getFileList(): Promise<string[]> {
    try {
      // fetch file list using git
      const maxBuffer = 10 * 1024 * 1024; // 10 MiB in bytes
      const stdout = (
        await rawExec('git ls-files', { maxBuffer, env: getChildEnv() })
      ).stdout;
      logger.debug('Got file list using git');
      fileList = stdout.split('\n');
    } catch (err) {
      logger.debug(
        { err },
        'Could not get file list using git, using glob instead',
      );
      if (isNullOrUndefined(fileList)) {
        fileList = await glob('**', {
          dot: true,
          nodir: true,
        });
      }
    }

    return fileList;
  }

  checkoutBranch(_branchName: string): Promise<LongCommitSha | null> {
    return Promise.resolve(null);
  }

  mergeAndPush(_branchName: string): Promise<void> {
    return Promise.resolve();
  }

  mergeToLocal(_branchName: string): Promise<void> {
    return Promise.resolve();
  }
}
