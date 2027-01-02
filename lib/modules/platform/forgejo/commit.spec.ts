import * as httpMock from '~test/http-mock.ts';
import { fakeSha, git } from '~test/util.ts';
import type {
  CommitFileDiff,
  CommitFilesConfig,
  CommitResult,
} from '../../../util/git/types.ts';
import { ForgejoHttp, setBaseUrl } from '../../../util/http/forgejo.ts';
import { pushCommitFiles, toChangeFileOperations } from './commit.ts';

const endpoint = 'https://forgejo.example.com';
const repository = 'some/repo';
const parentCommitSha = fakeSha('parent');
const localCommitSha = fakeSha('local');
const remoteCommitSha = fakeSha('remote');
const fetchedCommitSha = fakeSha('fetched');
const zeroSha = '0000000000000000000000000000000000000000';
const oldBlobSha = 'a'.repeat(40);
const newBlobSha = 'b'.repeat(40);

const http = new ForgejoHttp();

const commitConfig = {
  baseBranch: 'main',
  branchName: 'renovate/foo',
  files: [{ type: 'addition', path: 'package.json', contents: 'new' }],
  message: 'chore: update foo',
  trailers: ['Signed-off-by: Bot <bot@example.com>'],
} satisfies CommitFilesConfig;

const commitResult = {
  parentCommitSha,
  commitSha: localCommitSha,
  files: commitConfig.files,
} satisfies CommitResult;

function diffEntry(entry: Partial<CommitFileDiff>): CommitFileDiff {
  return {
    path: 'package.json',
    status: 'M',
    oldMode: '100644',
    newMode: '100644',
    oldSha: oldBlobSha,
    newSha: newBlobSha,
    ...entry,
  };
}

describe('modules/platform/forgejo/commit', () => {
  beforeEach(() => {
    setBaseUrl(endpoint);
    git.getBranchCommit.mockReturnValue(parentCommitSha);
    git.diffCommitFiles.mockResolvedValue([diffEntry({})]);
    git.getBlobContents.mockResolvedValue(Buffer.from('new'));
    git.fetchBranch.mockResolvedValue(fetchedCommitSha);
    git.pushPreparedCommit.mockResolvedValue(localCommitSha);
  });

  describe('toChangeFileOperations', () => {
    it('converts additions, modifications and deletions', async () => {
      git.getBlobContents.mockImplementation((sha) =>
        Promise.resolve(Buffer.from(`contents of ${sha.slice(0, 1)}`)),
      );

      const res = await toChangeFileOperations([
        diffEntry({
          path: 'new.txt',
          status: 'A',
          oldMode: '000000',
          oldSha: zeroSha,
        }),
        diffEntry({ path: 'changed.txt' }),
        diffEntry({
          path: 'deleted.txt',
          status: 'D',
          newMode: '000000',
          newSha: zeroSha,
        }),
      ]);

      expect(res).toEqual([
        {
          operation: 'create',
          path: 'new.txt',
          content: Buffer.from('contents of b').toString('base64'),
        },
        {
          operation: 'update',
          path: 'changed.txt',
          content: Buffer.from('contents of b').toString('base64'),
          sha: oldBlobSha,
        },
        { operation: 'delete', path: 'deleted.txt', sha: oldBlobSha },
      ]);
      expect(git.getBlobContents).toHaveBeenCalledTimes(2);
    });

    it.each`
      description                   | entry
      ${'executable addition'}      | ${{ status: 'A', oldMode: '000000', newMode: '100755' }}
      ${'symlink addition'}         | ${{ status: 'A', oldMode: '000000', newMode: '120000' }}
      ${'submodule addition'}       | ${{ status: 'A', oldMode: '000000', newMode: '160000' }}
      ${'executable bit change'}    | ${{ status: 'M', newMode: '100755' }}
      ${'executable modification'}  | ${{ status: 'M', oldMode: '100755', newMode: '100755' }}
      ${'submodule update'}         | ${{ status: 'M', oldMode: '160000', newMode: '160000' }}
      ${'type change'}              | ${{ status: 'T', newMode: '120000' }}
      ${'executable deletion'}      | ${{ status: 'D', oldMode: '100755', newMode: '000000' }}
      ${'addition over other mode'} | ${{ status: 'A', oldMode: '100644', newMode: '100644' }}
    `('returns null for $description', async ({ entry }) => {
      const res = await toChangeFileOperations([diffEntry(entry)]);

      expect(res).toBeNull();
    });
  });

  describe('pushCommitFiles', () => {
    it('creates the commit with the contents API', async () => {
      httpMock
        .scope(endpoint)
        .post(`/api/v1/repos/${repository}/contents`, {
          branch: 'main',
          new_branch: 'renovate/foo',
          force_overwrite_new_branch: true,
          message: 'chore: update foo\n\nSigned-off-by: Bot <bot@example.com>',
          files: [
            {
              operation: 'update',
              path: 'package.json',
              content: Buffer.from('new').toString('base64'),
              sha: oldBlobSha,
            },
          ],
        })
        .reply(201, { commit: { sha: remoteCommitSha } });

      const res = await pushCommitFiles(
        http,
        repository,
        commitConfig,
        commitResult,
      );

      expect(res).toBe(fetchedCommitSha);
      expect(git.diffCommitFiles).toHaveBeenCalledExactlyOnceWith(
        parentCommitSha,
        localCommitSha,
      );
      expect(git.resetToCommit).toHaveBeenCalledExactlyOnceWith(
        parentCommitSha,
      );
      expect(git.fetchBranch).toHaveBeenCalledExactlyOnceWith('renovate/foo');
      expect(git.pushPreparedCommit).not.toHaveBeenCalled();
    });

    it('uses git when there is no base branch', async () => {
      const res = await pushCommitFiles(
        http,
        repository,
        { ...commitConfig, baseBranch: undefined },
        commitResult,
      );

      expect(res).toBe(localCommitSha);
      expect(git.diffCommitFiles).not.toHaveBeenCalled();
      expect(git.pushPreparedCommit).toHaveBeenCalledOnce();
    });

    it('uses git when the local commit is not based on the base branch head', async () => {
      git.getBranchCommit.mockReturnValueOnce(fakeSha('other'));

      const res = await pushCommitFiles(
        http,
        repository,
        commitConfig,
        commitResult,
      );

      expect(res).toBe(localCommitSha);
      expect(git.getBranchCommit).toHaveBeenCalledExactlyOnceWith('main');
      expect(git.diffCommitFiles).not.toHaveBeenCalled();
      expect(git.pushPreparedCommit).toHaveBeenCalledExactlyOnceWith(
        commitConfig,
        commitResult,
      );
    });

    it('uses git when no files changed', async () => {
      git.diffCommitFiles.mockResolvedValueOnce([]);

      const res = await pushCommitFiles(
        http,
        repository,
        commitConfig,
        commitResult,
      );

      expect(res).toBe(localCommitSha);
      expect(git.pushPreparedCommit).toHaveBeenCalledExactlyOnceWith(
        commitConfig,
        commitResult,
      );
    });

    it('uses git when the change can not be expressed by the contents API', async () => {
      git.diffCommitFiles.mockResolvedValueOnce([
        diffEntry({ newMode: '100755' }),
      ]);

      const res = await pushCommitFiles(
        http,
        repository,
        commitConfig,
        commitResult,
      );

      expect(res).toBe(localCommitSha);
      expect(git.pushPreparedCommit).toHaveBeenCalledExactlyOnceWith(
        commitConfig,
        commitResult,
      );
    });

    it('uses git when the contents API request fails', async () => {
      httpMock
        .scope(endpoint)
        .post(`/api/v1/repos/${repository}/contents`)
        .reply(422, { message: 'sha does not match' });

      const res = await pushCommitFiles(
        http,
        repository,
        commitConfig,
        commitResult,
      );

      expect(res).toBe(localCommitSha);
      expect(git.resetToCommit).not.toHaveBeenCalled();
      expect(git.pushPreparedCommit).toHaveBeenCalledExactlyOnceWith(
        commitConfig,
        commitResult,
      );
    });
  });
});
