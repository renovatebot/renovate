import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { fakeSha, git } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import * as repository from '../../../util/cache/repository/index.ts';
import type { CommitFilesConfig } from '../../../util/git/types.ts';
import { setBaseUrl } from '../../../util/http/github.ts';
import { regEx } from '../../../util/regex.ts';
import * as branch from './branch.ts';
import * as github from './index.ts';
import { GithubScm } from './scm.ts';

// Unlike scm.spec.ts, which mocks ./index.ts, this spec runs the real GitHub platform state
// together with the real GithubScm. Only HTTP (nock) and git are mocked.

vi.mock('timers/promises');

vi.mock('../../../util/http/queue.ts');

const githubApiHost = 'https://api.github.com';
const appToken = 'ghs_123test';
const gitCommitSha = fakeSha('a1');
const fetchedSha = fakeSha('0abcdef');
const remoteCommitSha = fakeSha('b2');

const commitConfig = {
  baseBranch: 'master',
  branchName: 'renovate/foo',
  files: [{ type: 'addition', path: 'foo.bar', contents: 'foobar' }],
  message: 'Foobar',
  platformCommit: 'auto',
} satisfies CommitFilesConfig;

async function initGithub(token: string, forkToken?: string): Promise<void> {
  await github.initPlatform({
    token,
    username: 'renovate[bot]',
    gitAuthor: 'Renovate Bot <bot@example.com>',
  });
  hostRules.add({
    hostType: 'github',
    matchHost: githubApiHost,
    token: token.replace(regEx(/^ghs_/), 'x-access-token:ghs_'),
  });

  const scope = httpMock.scope(githubApiHost);
  scope.post('/graphql').reply(200, {
    data: {
      repository: {
        isFork: false,
        sshUrl: 'git@github.com:some/repo.git',
        isArchived: false,
        nameWithOwner: 'some/repo',
        squashMergeAllowed: true,
        defaultBranchRef: { name: 'master', target: { oid: '1234' } },
      },
    },
  });
  if (forkToken) {
    scope.get('/repos/some/repo/forks?per_page=100').reply(200, [
      {
        full_name: 'forked/repo',
        owner: { login: 'forked' },
        default_branch: 'master',
      },
    ]);
  }

  await github.initRepo({
    repository: 'some/repo',
    forkToken,
    forkOrg: forkToken ? 'forked' : undefined,
  });
}

describe('modules/platform/github/scm.integration', () => {
  const githubScm = new GithubScm();

  beforeEach(() => {
    GlobalConfig.reset();
    github.resetConfigs();
    setBaseUrl(githubApiHost);
    delete repository.getCache().platform;

    git.commitFiles.mockResolvedValue(gitCommitSha);
    git.prepareCommit.mockImplementation(({ files }) =>
      Promise.resolve({
        parentCommitSha: fakeSha('1234567'),
        commitSha: fakeSha('7654321'),
        files,
      }),
    );
    git.pushCommitToRenovateRef.mockResolvedValue(undefined);
    git.getCommitTreeSha.mockResolvedValue(fakeSha('0000000'));
    git.diffCommitTree.mockResolvedValue([
      {
        path: 'foo.bar',
        mode: '100644',
        type: 'blob',
        sha: fakeSha('abc0000'),
      },
    ]);
    git.fetchBranch.mockResolvedValue(fetchedSha);
  });

  // The personal access token row passes on the unfixed code too, so it is a guard, not a reproduction
  it.each`
    token        | platformCommit | desc
    ${appToken}  | ${'auto'}      | ${'GitHub App token'}
    ${appToken}  | ${'enabled'}   | ${'GitHub App token and platformCommit=enabled'}
    ${'ghp_123'} | ${'auto'}      | ${'personal access token (unaffected)'}
  `(
    'commits with git in fork mode with a $desc',
    async ({ token, platformCommit }) => {
      await initGithub(token, 'fork-token');

      const res = await githubScm.commitAndPush({
        ...commitConfig,
        platformCommit,
      });

      expect(res).toBe(gitCommitSha);
      expect(git.commitFiles).toHaveBeenCalledOnce();
      expect(git.prepareCommit).not.toHaveBeenCalled();
      expect(git.pushCommitToRenovateRef).not.toHaveBeenCalled();
    },
  );

  it('commits via the REST API with a GitHub App token outside fork mode', async () => {
    await initGithub(appToken);
    // The App token in the Authorization header proves the REST path was used with it.
    // Any REST call without a matching mock fails in http-mock's afterEach check.
    httpMock
      .scope(githubApiHost, {
        reqheaders: { authorization: `Bearer ${appToken}` },
      })
      .post('/repos/some/repo/git/trees')
      .reply(200, { sha: '111' })
      .post('/repos/some/repo/git/commits')
      .reply(200, { sha: remoteCommitSha })
      .head(`/repos/some/repo/git/commits/${remoteCommitSha}`)
      .reply(200)
      .post('/repos/some/repo/git/refs')
      .reply(201);
    vi.spyOn(branch, 'remoteBranchExists').mockResolvedValueOnce(false);

    const res = await githubScm.commitAndPush(commitConfig);

    expect(res).toBe(fetchedSha);
    expect(git.commitFiles).not.toHaveBeenCalled();
  });
});
