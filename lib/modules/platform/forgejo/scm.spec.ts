import { fakeSha, git, logger } from '~test/util.ts';
import type {
  CommitFilesConfig,
  CommitResult,
} from '../../../util/git/types.ts';
import * as _forgejo from './index.ts';
import { ForgejoScm } from './scm.ts';

vi.mock('./index.ts');
const forgejo = vi.mocked(_forgejo);

describe('modules/platform/forgejo/scm', () => {
  const forgejoScm = new ForgejoScm();

  const commitResult = {
    parentCommitSha: fakeSha('parent'),
    commitSha: fakeSha('commit'),
    files: [],
  } satisfies CommitResult;

  const commitObj = {
    baseBranch: 'main',
    branchName: 'branch',
    files: [],
    message: 'msg',
  } satisfies CommitFilesConfig;

  beforeEach(() => {
    git.prepareCommit.mockResolvedValue(commitResult);
    git.pushPreparedCommit.mockResolvedValue(fakeSha('commit'));
    forgejo.pushCommitFiles.mockResolvedValue(fakeSha('forgejo'));
  });

  describe('prepareCommit()', () => {
    it('returns the prepared commit without pushing it', async () => {
      const config = { ...commitObj, platformCommit: 'enabled' as const };

      const res = await forgejoScm.prepareCommit(config);

      expect(res?.sha).toBe(fakeSha('commit'));
      expect(git.prepareCommit).toHaveBeenCalledExactlyOnceWith(config);
      expect(git.pushPreparedCommit).not.toHaveBeenCalled();
      expect(forgejo.pushCommitFiles).not.toHaveBeenCalled();
    });

    it('returns null and logs if there is nothing to commit using platformCommit', async () => {
      git.prepareCommit.mockResolvedValueOnce(null);

      const res = await forgejoScm.prepareCommit({
        ...commitObj,
        files: [{ type: 'deletion', path: 'foo.bar' }],
        platformCommit: 'enabled',
      });

      expect(res).toBeNull();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { branchName: 'branch', files: ['foo.bar'] },
        'Platform-native commit: unable to prepare for commit',
      );
    });
  });

  describe('commitAndPush()', () => {
    it('platformCommit = enabled => delegate to forgejo', async () => {
      const config = { ...commitObj, platformCommit: 'enabled' as const };

      const res = await forgejoScm.commitAndPush(config);

      expect(res).toBe(fakeSha('forgejo'));
      expect(forgejo.pushCommitFiles).toHaveBeenCalledExactlyOnceWith(
        config,
        commitResult,
      );
      expect(git.pushPreparedCommit).not.toHaveBeenCalled();
    });

    it.each(['auto', 'disabled', undefined] as const)(
      'platformCommit = %s => delegate to git',
      async (platformCommit) => {
        const config = { ...commitObj, platformCommit };

        const res = await forgejoScm.commitAndPush(config);

        expect(res).toBe(fakeSha('commit'));
        expect(git.pushPreparedCommit).toHaveBeenCalledExactlyOnceWith(
          config,
          commitResult,
        );
        expect(forgejo.pushCommitFiles).not.toHaveBeenCalled();
      },
    );
  });
});
