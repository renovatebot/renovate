import { logger } from '../../../logger/index.ts';
import * as git from '../../../util/git/index.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import { DefaultGitScm } from '../default-scm.ts';
import type { PreparedCommit } from '../types.ts';
import { pushCommitFiles } from './index.ts';

export class ForgejoScm extends DefaultGitScm {
  override async prepareCommit(
    commitConfig: CommitFilesConfig,
  ): Promise<PreparedCommit | null> {
    if (commitConfig.platformCommit !== 'enabled') {
      return await super.prepareCommit(commitConfig);
    }

    const commitResult = await git.prepareCommit(commitConfig);
    if (!commitResult) {
      logger.debug(
        {
          branchName: commitConfig.branchName,
          files: commitConfig.files.map(({ path }) => path),
        },
        'Platform-native commit: unable to prepare for commit',
      );
      return null;
    }

    return {
      sha: commitResult.commitSha,
      push: () => pushCommitFiles(commitConfig, commitResult),
    };
  }
}
