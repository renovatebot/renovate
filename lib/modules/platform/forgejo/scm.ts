import * as git from '../../../util/git/index.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import type { LongCommitSha } from '../../../util/schema-utils/git.ts';
import { DefaultGitScm } from '../default-scm.ts';
import { commitFiles } from './index.ts';

export class ForgejoScm extends DefaultGitScm {
  override async commitAndPush(
    commitConfig: CommitFilesConfig,
  ): Promise<LongCommitSha | null> {
    if (commitConfig.platformCommit === 'enabled') {
      return await commitFiles(commitConfig);
    }
    return await git.commitFiles(commitConfig);
  }
}
