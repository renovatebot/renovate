import { fakeSha, git } from '~test/util.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import * as _forgejo from './index.ts';
import { ForgejoScm } from './scm.ts';

vi.mock('./index.ts');
const forgejo = vi.mocked(_forgejo);

describe('modules/platform/forgejo/scm', () => {
  const forgejoScm = new ForgejoScm();

  const commitObj = {
    baseBranch: 'main',
    branchName: 'branch',
    files: [],
    message: 'msg',
  } satisfies CommitFilesConfig;

  beforeEach(() => {
    git.commitFiles.mockResolvedValue(fakeSha('git'));
    forgejo.commitFiles.mockResolvedValue(fakeSha('forgejo'));
  });

  it('platformCommit = enabled => delegate to forgejo', async () => {
    const res = await forgejoScm.commitAndPush({
      ...commitObj,
      platformCommit: 'enabled',
    });

    expect(res).toBe(fakeSha('forgejo'));
    expect(forgejo.commitFiles).toHaveBeenCalledExactlyOnceWith({
      ...commitObj,
      platformCommit: 'enabled',
    });
    expect(git.commitFiles).not.toHaveBeenCalled();
  });

  it.each(['auto', 'disabled', undefined] as const)(
    'platformCommit = %s => delegate to git',
    async (platformCommit) => {
      const res = await forgejoScm.commitAndPush({
        ...commitObj,
        platformCommit,
      });

      expect(res).toBe(fakeSha('git'));
      expect(git.commitFiles).toHaveBeenCalledExactlyOnceWith({
        ...commitObj,
        platformCommit,
      });
      expect(forgejo.commitFiles).not.toHaveBeenCalled();
    },
  );
});
