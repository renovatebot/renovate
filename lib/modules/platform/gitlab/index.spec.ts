// TODO fix mocks
import _timers from 'node:timers/promises';
import { mockDeep } from 'vitest-mock-extended';
import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { fakeSha, git, logger } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import {
  CONFIG_GIT_URL_UNAVAILABLE,
  REPOSITORY_ARCHIVED,
  REPOSITORY_CHANGED,
  REPOSITORY_DISABLED,
  REPOSITORY_EMPTY,
  REPOSITORY_MIRRORED,
  REPOSITORY_PENDING_DELETION,
} from '../../../constants/error-messages.ts';
import type { BranchStatus } from '../../../types/index.ts';
import * as memCache from '../../../util/cache/memory/index.ts';
import * as repoCache from '../../../util/cache/repository/index.ts';
import { toBase64 } from '../../../util/string.ts';
import { isLimitReached, setMaxLimit } from '../../../workers/global/limits.ts';
import type { RepoParams } from '../index.ts';
import * as prBodyModule from '../utils/pr-body.ts';
import * as gitlab from './index.ts';

vi.mock('../../../util/git/index.ts', () => mockDeep());
vi.mock('timers/promises');
vi.mock('../utils/pr-body.ts', { spy: true });

const timers = vi.mocked(_timers);

const gitlabApiHost = 'https://gitlab.com';

const branchSha = fakeSha('branchSha');
const mrListPath =
  '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me';
const mergeRefSha = fakeSha('mergeRefSha');

function mockBranchMr(
  scope: httpMock.Scope,
  mr: Record<string, unknown>,
): void {
  scope
    .get(mrListPath)
    .reply(200, [
      {
        iid: 91,
        title: 'some change',
        source_branch: 'some-branch',
        target_branch: 'master',
        state: 'opened',
        description: 'a merge request',
        detailed_merge_status: 'mergeable',
        created_at: '2025-05-19T12:00:00.000Z',
        updated_at: '2025-05-19T12:00:00.000Z',
      },
    ])
    .get(
      '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
    )
    .reply(200, {
      iid: 91,
      title: 'some change',
      source_branch: 'some-branch',
      target_branch: 'master',
      state: 'opened',
      ...mr,
    });
}

describe('modules/platform/gitlab/index', () => {
  beforeEach(() => {
    GlobalConfig.reset();
    git.branchExists.mockReturnValue(true);
    git.isBranchBehindBase.mockResolvedValue(true);
    git.getBranchCommit.mockReturnValue(branchSha);
    hostRules.add({
      token: '123test',
    });
    vi.stubEnv('GITLAB_IGNORE_REPO_URL', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_BRANCH_STATUS_CHECK_ATTEMPTS', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_BRANCH_STATUS_DELAY', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_AUTO_APPROVE_TOKEN', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_MERGE_REQUEST_DELAY', undefined);
    vi.stubEnv('RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE', undefined);
    vi.stubEnv('RENOVATE_X_PLATFORM_VERSION', undefined);

    gitlab.resetPlatform();
    memCache.init();
    repoCache.resetCache();
  });

  async function initFakePlatform(version: string) {
    httpMock
      .scope(gitlabApiHost)
      .get('/api/v4/user')
      .reply(200, {
        email: 'a@b.com',
        name: 'Renovate Bot',
      })
      .get('/api/v4/version')
      .reply(200, {
        version: `${version}-ee`,
      });

    await gitlab.initPlatform({
      token: 'some-token',
      endpoint: undefined,
    });
  }

  describe('initPlatform()', () => {
    it('should throw if no token', async () => {
      await expect(gitlab.initPlatform({})).rejects.toThrow(
        'Init: You must configure a GitLab personal access token',
      );
    });

    it('should throw if endpoint is not a valid URL', async () => {
      await expect(
        gitlab.initPlatform({
          token: 'some-token',
          endpoint: 'not-a-url',
        }),
      ).rejects.toThrow('Invalid GitLab endpoint URL');
    });

    it('should throw if auth fails', async () => {
      // user
      httpMock.scope(gitlabApiHost).get('/api/v4/user').reply(403);
      const res = gitlab.initPlatform({
        token: 'some-token',
        endpoint: undefined,
      });
      await expect(res).rejects.toThrow('Init: Authentication failure');
    });

    it('should default to gitlab.com', async () => {
      httpMock.scope(gitlabApiHost).get('/api/v4/user').reply(200, {
        email: 'a@b.com',
        name: 'Renovate Bot',
      });
      httpMock.scope(gitlabApiHost).get('/api/v4/version').reply(200, {
        version: '13.3.6-ee',
      });
      await expect(
        gitlab.initPlatform({
          token: 'some-token',
          endpoint: undefined,
        }),
      ).resolves.toEqual({
        endpoint: 'https://gitlab.com/api/v4/',
        gitAuthor: 'Renovate Bot <a@b.com>',
      });
    });

    it('should accept custom endpoint', async () => {
      const endpoint = 'https://gitlab.renovatebot.com';
      httpMock
        .scope(endpoint)
        .get('/user')
        .reply(200, {
          email: 'a@b.com',
          name: 'Renovate Bot',
        })
        .get('/version')
        .reply(200, {
          version: '13.3.6-ee',
        });
      await expect(
        gitlab.initPlatform({
          endpoint,
          token: 'some-token',
        }),
      ).resolves.toEqual({
        endpoint: 'https://gitlab.renovatebot.com/',
        gitAuthor: 'Renovate Bot <a@b.com>',
      });
    });

    it('should reuse existing gitAuthor', async () => {
      httpMock.scope(gitlabApiHost).get('/api/v4/version').reply(200, {
        version: '13.3.6-ee',
      });
      await expect(
        gitlab.initPlatform({
          token: 'some-token',
          endpoint: undefined,
          gitAuthor: 'somebody',
        }),
      ).resolves.toEqual({ endpoint: 'https://gitlab.com/api/v4/' });
    });
  });

  describe('getRepos', () => {
    it('should throw an error if it receives an error', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false',
        )
        .replyWithError('getRepos error');
      await expect(gitlab.getRepos()).rejects.toThrow('getRepos error');
    });

    it('should return an array of repos', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'c/d',
          },
          {
            path_with_namespace: 'c/f',
            mirror: true,
          },
        ]);
      const repos = await gitlab.getRepos();
      expect(repos).toEqual(['a/b', 'c/d']);
    });

    it('should return an array of repos including mirrors', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'c/d',
          },
          {
            path_with_namespace: 'c/f',
            mirror: true,
          },
        ]);
      const repos = await gitlab.getRepos({ includeMirrors: true });
      expect(repos).toEqual(['a/b', 'c/d', 'c/f']);
    });

    it('should exclude repos that are marked for deletion', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'c/d',
            marked_for_deletion_at: '2026-09-10',
          },
        ]);
      const repos = await gitlab.getRepos();
      expect(repos).toEqual(['a/b']);
    });

    it('should encode the requested topics into the URL', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false&topic=one%2Ctwo',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'c/d',
          },
        ]);
      const repos = await gitlab.getRepos({ topics: ['one', 'two'] });
      expect(repos).toEqual(['a/b', 'c/d']);
    });

    it('should query the groups endpoint for each namespace', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/groups/a/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false&include_subgroups=true&with_shared=false',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
        ])
        .get(
          '/api/v4/groups/c%2Fd/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false&include_subgroups=true&with_shared=false',
        )
        .reply(200, [
          {
            path_with_namespace: 'c/d/e',
          },
          {
            path_with_namespace: 'c/d/f',
          },
        ]);
      const repos = await gitlab.getRepos({ namespaces: ['a', 'c/d'] });
      expect(repos).toEqual(['a/b', 'c/d/e', 'c/d/f']);
    });

    it('should consider topics when querying the groups endpoint', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/groups/a/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false&include_subgroups=true&with_shared=false&topic=one%2Ctwo',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'a/c',
          },
        ]);
      const repos = await gitlab.getRepos({
        namespaces: ['a'],
        topics: ['one', 'two'],
      });
      expect(repos).toEqual(['a/b', 'a/c']);
    });

    it('should include order and sort query parameters', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects?membership=true&per_page=100&with_merge_requests_enabled=true&min_access_level=30&archived=false&order_by=updated_at&sort=desc',
        )
        .reply(200, [
          {
            path_with_namespace: 'a/b',
          },
          {
            path_with_namespace: 'a/c',
          },
        ]);
      const repos = await gitlab.getRepos({
        order: 'desc',
        sort: 'updated_at',
      });
      expect(repos).toEqual(['a/b', 'a/c']);
    });
  });

  async function initRepo(
    repoParams: RepoParams = {
      repository: 'some/repo',
    },
    repoResp: httpMock.Body | null = null,
    scope = httpMock.scope(gitlabApiHost),
  ): Promise<httpMock.Scope> {
    const repo = repoParams.repository;
    const justRepo = repo.split('/').slice(0, 2).join('/');
    scope.get(`/api/v4/projects/${encodeURIComponent(repo)}`).reply(
      200,
      repoResp ?? {
        default_branch: 'master',
        http_url_to_repo: `https://gitlab.com/${justRepo}.git`,
      },
    );
    await gitlab.initRepo(repoParams);
    return scope;
  }

  describe('initRepo', () => {
    const okReturn = { default_branch: 'master', url: 'https://some-url' };

    it(`should escape all forward slashes in project names`, async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo%2Fproject')
        .reply(200, okReturn);
      await expect(
        gitlab.initRepo({
          repository: 'some/repo/project',
        }),
      ).resolves.toEqual({
        defaultBranch: 'master',
        isFork: false,
        repoFingerprint: expect.any(String),
      });
    });

    it('should throw an error if receiving an error', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .replyWithError('always error');
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow('always error');
    });

    it('should throw an error if repository is archived', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { archived: true });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_ARCHIVED);
    });

    it('should throw an error if repository is marked for deletion', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { marked_for_deletion_at: '2026-09-10' });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_PENDING_DELETION);
    });

    it('should throw an error if repository is a mirror', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { mirror: true });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_MIRRORED);
    });

    it('should not throw an error if repository is a mirror when includeMirrors option is set', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, {
          default_branch: 'master',
          mirror: true,
        });
      GlobalConfig.set({ includeMirrors: true });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).resolves.toEqual({
        defaultBranch: 'master',
        isFork: false,
        repoFingerprint: expect.any(String),
      });
    });

    it('should throw an error if repository access is disabled', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { repository_access_level: 'disabled' });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_DISABLED);
    });

    it('should throw an error if MRs are disabled', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { merge_requests_access_level: 'disabled' });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_DISABLED);
    });

    it('should throw an error if repository has empty_repo property', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { empty_repo: true });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_EMPTY);
    });

    it('should throw an error if repository is empty', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, { default_branch: null });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo',
        }),
      ).rejects.toThrow(REPOSITORY_EMPTY);
    });

    it('should fall back if http_url_to_repo is empty', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo%2Fproject')
        .reply(200, {
          default_branch: 'master',
          http_url_to_repo: null,
        });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo/project',
        }),
      ).resolves.toEqual({
        defaultBranch: 'master',
        isFork: false,
        repoFingerprint: expect.any(String),
      });
    });

    it('should use ssh_url_to_repo if gitUrl is set to ssh', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo%2Fproject')
        .reply(200, {
          default_branch: 'master',
          http_url_to_repo: `https://gitlab.com/some%2Frepo%2Fproject.git`,
          ssh_url_to_repo: `ssh://git@gitlab.com/some%2Frepo%2Fproject.git`,
        });
      await gitlab.initRepo({
        repository: 'some/repo/project',
        gitUrl: 'ssh',
      });

      expect(git.initRepo.mock.calls).toMatchObject([
        [{ url: 'ssh://git@gitlab.com/some%2Frepo%2Fproject.git' }],
      ]);
    });

    it('should throw if ssh_url_to_repo is not present but gitUrl is set to ssh', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/some%2Frepo%2Fproject')
        .reply(200, {
          default_branch: 'master',
          http_url_to_repo: `https://gitlab.com/some%2Frepo%2Fproject.git`,
        });
      await expect(
        gitlab.initRepo({
          repository: 'some/repo/project',
          gitUrl: 'ssh',
        }),
      ).rejects.toThrow(CONFIG_GIT_URL_UNAVAILABLE);
    });

    it('should fall back respecting when GITLAB_IGNORE_REPO_URL is set', async () => {
      vi.stubEnv('GITLAB_IGNORE_REPO_URL', 'true');
      const selfHostedUrl = 'http://mycompany.com/gitlab';
      httpMock
        .scope(selfHostedUrl)
        .get('/api/v4/user')
        .reply(200, {
          email: 'a@b.com',
          name: 'Renovate Bot',
        })
        .get('/api/v4/version')
        .reply(200, {
          version: '13.8.0',
        });
      await gitlab.initPlatform({
        endpoint: `${selfHostedUrl}/api/v4`,
        token: 'mytoken',
      });
      httpMock
        .scope(selfHostedUrl)
        .get('/api/v4/projects/some%2Frepo%2Fproject')
        .reply(200, {
          default_branch: 'master',
          http_url_to_repo: `http://other.host.com/gitlab/some/repo/project.git`,
        });
      await gitlab.initRepo({
        repository: 'some/repo/project',
      });
      expect(git.initRepo.mock.calls).toMatchObject([
        [
          {
            url: 'http://oauth2:123test@mycompany.com/gitlab/some/repo/project.git',
          },
        ],
      ]);
    });
  });

  describe('commitFiles', () => {
    const preparedParentSha = fakeSha('gitlab-prepared-parent');
    const preparedCommitSha = fakeSha('gitlab-prepared-commit');
    const fetchedSha = fakeSha('gitlab-fetched-sha');

    beforeEach(async () => {
      await initRepo();
      setMaxLimit('Commits', 1);
      git.prepareCommit.mockImplementation((commitConfig) =>
        Promise.resolve({
          parentCommitSha: preparedParentSha,
          commitSha: preparedCommitSha,
          files: commitConfig.files,
        }),
      );
      git.fetchBranch.mockResolvedValue(fetchedSha);
    });

    it('returns null when prepareCommit returns null', async () => {
      git.prepareCommit.mockResolvedValueOnce(null);

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
        ],
        message: 'msg',
      });

      expect(res).toBeNull();
      expect(git.getFile).not.toHaveBeenCalled();
      expect(git.resetToCommit).not.toHaveBeenCalled();
      expect(git.fetchBranch).not.toHaveBeenCalled();
    });

    it('falls back to git commit and push when the commit contains a symlink', async () => {
      const gitSha = fakeSha('gitlab-git-commit');
      git.commitFiles.mockResolvedValueOnce(gitSha);
      const commitConfig = {
        branchName: 'some-branch',
        files: [
          {
            type: 'addition' as const,
            path: 'link',
            contents: 'target',
            isSymlink: true,
          },
        ],
        message: 'msg',
      };

      const res = await gitlab.commitFiles(commitConfig);

      expect(res).toBe(gitSha);
      expect(git.commitFiles).toHaveBeenCalledExactlyOnceWith(commitConfig);
      expect(git.prepareCommit).not.toHaveBeenCalled();
      expect(isLimitReached('Commits')).toBeFalse();
    });

    it.each([{ message: 'title\n\nbody' }, { message: ['title', 'body'] }])(
      'includes trailers in the API commit message for $message',
      async ({ message }) => {
        const trailers = [
          'Signed-off-by: Renovate Bot <bot@example.com>',
          'X-Test: value',
        ];
        const scope = httpMock
          .scope(gitlabApiHost)
          .post('/api/v4/projects/some%2Frepo/repository/commits', {
            branch: 'some-branch',
            start_sha: preparedParentSha,
            commit_message:
              'title\n\nbody\n\nSigned-off-by: Renovate Bot <bot@example.com>\nX-Test: value',
            actions: [{ action: 'delete', file_path: 'old.txt' }],
            force: true,
          })
          .reply(201, { id: preparedCommitSha });

        const res = await gitlab.commitFiles({
          branchName: 'some-branch',
          files: [{ type: 'deletion', path: 'old.txt' }],
          message,
          trailers,
        });

        expect(scope.isDone()).toBeTrue();
        expect(res).toBe(fetchedSha);
      },
    );

    it('returns null when no actions are generated', async () => {
      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [],
        message: 'msg',
      });

      expect(res).toBeNull();
      expect(git.prepareCommit).toHaveBeenCalled();
      expect(git.resetToCommit).not.toHaveBeenCalled();
      expect(git.fetchBranch).not.toHaveBeenCalled();
    });

    it('returns null when prepareCommit filters all changes out', async () => {
      git.prepareCommit.mockResolvedValueOnce({
        parentCommitSha: preparedParentSha,
        commitSha: preparedCommitSha,
        files: [],
      });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
        ],
        message: 'msg',
      });

      expect(res).toBeNull();
      expect(git.prepareCommit).toHaveBeenCalled();
      expect(git.getFile).not.toHaveBeenCalled();
      expect(git.resetToCommit).not.toHaveBeenCalled();
      expect(git.fetchBranch).not.toHaveBeenCalled();
    });

    it('creates a commit via the GitLab API for create, update and delete actions', async () => {
      // First file exists on the branch (update), second does not (create).
      git.getFile.mockResolvedValueOnce('existing').mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'title\n\nbody',
          actions: [
            {
              action: 'update',
              file_path: 'existing.txt',
              content: 'updated',
            },
            {
              action: 'create',
              file_path: 'new.txt',
              content: 'created',
            },
            {
              action: 'delete',
              file_path: 'old.txt',
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'existing.txt',
            contents: 'updated',
          },
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
          {
            type: 'deletion',
            path: 'old.txt',
          },
        ],
        message: ['title', 'body'],
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.prepareCommit).toHaveBeenCalled();
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(git.getFile).toHaveBeenNthCalledWith(1, 'existing.txt', 'master');
      expect(git.getFile).toHaveBeenNthCalledWith(2, 'new.txt', 'master');
      expect(res).toBe(fetchedSha);
    });

    it('returns the API sha for a single create action', async () => {
      git.getFile.mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'msg',
          actions: [
            {
              action: 'create',
              file_path: 'new.txt',
              content: 'created',
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
        ],
        message: 'msg',
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(isLimitReached('Commits')).toBeTrue();
      expect(res).toBe(fetchedSha);
    });

    it('falls back to the default branch when baseBranch is undefined', async () => {
      git.getFile.mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'msg',
          actions: [
            {
              action: 'create',
              file_path: 'new.txt',
              content: 'created',
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
        ],
        message: 'msg',
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.getFile).toHaveBeenCalledWith('new.txt', 'master');
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(res).toBe(fetchedSha);
    });

    it('base64 encodes binary file contents', async () => {
      git.getFile.mockResolvedValueOnce(null);
      const contents = Buffer.from([0x00, 0x01, 0x02, 0x03]);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'msg',
          actions: [
            {
              action: 'create',
              file_path: 'binary.bin',
              content: contents.toString('base64'),
              encoding: 'base64',
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'cccccccccccccccccccccccccccccccccccccccc',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'binary.bin',
            contents,
          },
        ],
        message: 'msg',
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(res).toBe(fetchedSha);
    });

    it('adds a chmod action for executable files and recreates the branch from the base branch', async () => {
      git.getFile.mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'msg',
          actions: [
            {
              action: 'create',
              file_path: 'script.sh',
              content: 'echo hi',
            },
            {
              action: 'chmod',
              file_path: 'script.sh',
              execute_filemode: true,
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'dddddddddddddddddddddddddddddddddddddddd',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'script.sh',
            contents: 'echo hi',
            isExecutable: true,
          },
        ],
        message: 'msg',
        baseBranch: 'develop',
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.getFile).toHaveBeenCalledWith('script.sh', 'develop');
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(res).toBe(fetchedSha);
    });

    it('handles null contents as an empty file', async () => {
      git.getFile.mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits', {
          branch: 'some-branch',
          start_sha: preparedParentSha,
          commit_message: 'msg',
          actions: [
            {
              action: 'create',
              file_path: 'empty.txt',
              content: '',
            },
          ],
          force: true,
        })
        .reply(201, {
          id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'empty.txt',
            contents: null,
          },
        ],
        message: 'msg',
      });

      expect(scope.isDone()).toBeTrue();
      expect(git.resetToCommit).toHaveBeenCalledWith(preparedParentSha);
      expect(git.fetchBranch).toHaveBeenCalledWith('some-branch');
      expect(res).toBe(fetchedSha);
    });

    it('returns null and logs a warning when the API call fails', async () => {
      git.getFile.mockResolvedValueOnce(null);

      const scope = httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/repository/commits')
        .reply(400, {
          message: 'bad request',
        });

      const res = await gitlab.commitFiles({
        branchName: 'some-branch',
        files: [
          {
            type: 'addition',
            path: 'new.txt',
            contents: 'created',
          },
        ],
        message: 'msg',
      });

      expect(scope.isDone()).toBeTrue();
      expect(res).toBeNull();
      expect(isLimitReached('Commits')).toBeFalse();
      expect(git.resetToCommit).not.toHaveBeenCalled();
      expect(git.fetchBranch).not.toHaveBeenCalled();
    });
  });

  describe('getBranchForceRebase', () => {
    it('should return false for merge_method=merge', async () => {
      await initRepo(
        {
          repository: 'some/repo/project',
        },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_method: 'merge',
        },
      );
      await expect(gitlab.getBranchForceRebase()).resolves.toBeFalse();
    });

    it('should return true for merge_method=ff', async () => {
      await initRepo(
        {
          repository: 'some/repo/project',
        },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_method: 'ff',
        },
      );
      await expect(gitlab.getBranchForceRebase()).resolves.toBeTrue();
    });
  });

  describe('isBranchMergeQueueEnabled', () => {
    it('should return true when merge trains are enabled', async () => {
      await initRepo(
        {
          repository: 'some/repo/project',
        },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_trains_enabled: true,
        },
      );
      await expect(
        gitlab.isBranchMergeQueueEnabled('master'),
      ).resolves.toBeTrue();
    });

    it('should return false when merge trains are disabled', async () => {
      await initRepo(
        {
          repository: 'some/repo/project',
        },
        {
          default_branch: 'master',
          http_url_to_repo: null,
        },
      );
      await expect(
        gitlab.isBranchMergeQueueEnabled('master'),
      ).resolves.toBeFalse();
    });
  });

  describe('getBranchPr(branchName)', () => {
    it('should return null if no PR exists', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);

      const pr = await gitlab.getBranchPr('some-branch');
      expect(pr).toBeNull();
    });

    it('should return the PR object', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'some change',
          state: 'opened',
          created_at: '2025-05-19T12:00:00.000Z',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
        });
      const pr = await gitlab.getBranchPr('some-branch');
      expect(pr).toMatchObject({
        number: 91,
        sourceBranch: 'some-branch',
        state: 'open',
        targetBranch: 'master',
        title: 'some change',
      });
    });

    it('should strip draft prefix from title', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'Draft: some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'Draft: some change',
          state: 'opened',
          created_at: '2025-05-19T12:00:00.000Z',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
        });
      const pr = await gitlab.getBranchPr('some-branch');
      expect(pr).toMatchObject({
        isDraft: true,
        number: 91,
        title: 'some change',
      });
    });

    it('should strip deprecated draft prefix from title', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'WIP: some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'WIP: some change',
          state: 'opened',
          created_at: '2025-05-19T12:00:00.000Z',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
        });
      const pr = await gitlab.getBranchPr('some-branch');
      expect(pr).toMatchObject({
        isDraft: true,
        number: 91,
        title: 'some change',
      });
    });
  });

  describe('getBranchStatus(branchName, ignoreTests)', () => {
    it('returns pending if no results', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('yellow');
    });

    it('returns success if no results with merged results pipeline success', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'some change',
          state: 'opened',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
          head_pipeline: {
            status: 'success',
            sha: 'abcd',
          },
          sha: 'defg',
        });
      const res = await gitlab.getBranchStatus('some-branch', true);
      expect(res).toBe('green');
    });

    it('returns success if all are success', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { context: 'renovate/stability-days', status: 'success' },
          { context: 'renovate/other', status: 'success' },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('green');
    });

    it('returns pending if all are internal success', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { name: 'renovate/stability-days', status: 'success' },
          { name: 'renovate/other', status: 'success' },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', false);
      expect(res).toBe('yellow');
    });

    it('returns pending if merge request with no pipelines', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'some change',
          state: 'opened',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
          sha: 'abcd',
        });
      const res = await gitlab.getBranchStatus('some-branch', false);
      expect(res).toBe('yellow');
    });

    it('returns pending if all are internal success with no merged results pipeline', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { name: 'renovate/stability-days', status: 'success' },
          { name: 'renovate/other', status: 'success' },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'some change',
          state: 'opened',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
          head_pipeline: {
            status: 'success',
            sha: 'abcd',
          },
          sha: 'abcd',
        });
      const res = await gitlab.getBranchStatus('some-branch', false);
      expect(res).toBe('yellow');
    });

    it('returns success if all are internal success with merged results pipeline success', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { name: 'renovate/stability-days', status: 'success' },
          { name: 'renovate/other', status: 'success' },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 91,
            title: 'some change',
            source_branch: 'some-branch',
            target_branch: 'master',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/91?include_diverged_commits_count=1',
        )
        .reply(200, {
          iid: 91,
          title: 'some change',
          state: 'opened',
          additions: 1,
          deletions: 1,
          commits: 1,
          source_branch: 'some-branch',
          target_branch: 'master',
          base: {
            sha: '1234',
          },
          head_pipeline: {
            status: 'success',
            sha: 'defg',
          },
          sha: 'abcd',
        });
      const res = await gitlab.getBranchStatus('some-branch', false);
      expect(res).toBe('green');
    });

    it('returns success if optional jobs fail', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { status: 'success' },
          { status: 'failed', allow_failure: true },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('green');
    });

    it('returns success if all are optional', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ status: 'failed', allow_failure: true }])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('green');
    });

    it('returns success if job is skipped', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ status: 'success' }, { status: 'skipped' }])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('green');
    });

    it('returns yellow if there are no jobs expect skipped', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ status: 'skipped' }])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('yellow');
    });

    it('returns failure if any mandatory jobs fails and one job is skipped', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ status: 'skipped' }, { status: 'failed' }])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('red');
    });

    it('returns failure if any mandatory jobs fails', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { status: 'success' },
          { status: 'failed', allow_failure: true },
          { status: 'failed' },
        ])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('red');
    });

    it('maps custom statuses to yellow', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ status: 'success' }, { status: 'foo' }])
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatus('somebranch', true);
      expect(res).toBe('yellow');
    });

    it('throws repository-changed', async () => {
      expect.assertions(1);
      git.branchExists.mockReturnValue(false);
      await initRepo();
      await expect(gitlab.getBranchStatus('somebranch', true)).rejects.toThrow(
        REPOSITORY_CHANGED,
      );
    });
  });

  describe('getBranchStatusCheck', () => {
    it('returns null if no results', async () => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, []);
      const res = await gitlab.getBranchStatusCheck(
        'somebranch',
        'some-context',
      );
      expect(res).toBeNull();
    });

    it('returns null if no matching results', async () => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [{ name: 'context-1', status: 'pending' }]);
      const res = await gitlab.getBranchStatusCheck(
        'somebranch',
        'some-context',
      );
      expect(res).toBeNull();
    });

    it('returns status if name found', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { name: 'context-1', status: 'pending' },
          { name: 'some-context', status: 'success' },
          { name: 'context-3', status: 'failed' },
        ]);
      const res = await gitlab.getBranchStatusCheck(
        'somebranch',
        'some-context',
      );
      expect(res).toBe('green');
    });

    it('returns yellow if unknown status found', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [
          { name: 'context-1', status: 'pending' },
          { name: 'some-context', status: 'something' },
          { name: 'context-3', status: 'failed' },
        ]);
      const res = await gitlab.getBranchStatusCheck(
        'somebranch',
        'some-context',
      );
      expect(res).toBe('yellow');
    });

    it('returns status from the merged results pipeline commit', async () => {
      const scope = await initRepo();
      scope
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${mergeRefSha}/statuses`,
        )
        .reply(200, [{ name: 'some-context', status: 'failed' }]);
      mockBranchMr(scope, {
        sha: branchSha,
        head_pipeline: {
          id: 456,
          status: 'running',
          sha: mergeRefSha,
          source: 'merge_request_event',
        },
      });

      const res = await gitlab.getBranchStatusCheck(
        'some-branch',
        'some-context',
      );

      expect(res).toBe('red');
    });

    it.each`
      case                         | sha                    | headPipeline
      ${'MR is outdated'}          | ${fakeSha('outdated')} | ${{ id: 456, status: 'running', sha: mergeRefSha, source: 'merge_request_event' }}
      ${'pipeline is not for MR'}  | ${branchSha}           | ${{ id: 456, status: 'running', sha: mergeRefSha, source: 'push' }}
      ${'pipeline has no id'}      | ${branchSha}           | ${{ status: 'running', sha: mergeRefSha, source: 'merge_request_event' }}
      ${'pipeline has no sha'}     | ${branchSha}           | ${{ id: 456, status: 'running', source: 'merge_request_event' }}
      ${'pipeline is on the head'} | ${branchSha}           | ${{ id: 456, status: 'running', sha: branchSha, source: 'merge_request_event' }}
    `(
      'ignores the MR head pipeline when $case',
      async ({ sha, headPipeline }) => {
        const scope = await initRepo();
        scope
          .get(
            `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
          )
          .reply(200, []);
        mockBranchMr(scope, { sha, head_pipeline: headPipeline });

        const res = await gitlab.getBranchStatusCheck(
          'some-branch',
          'some-context',
        );

        expect(res).toBeNull();
      },
    );
  });

  describe('setBranchStatus', () => {
    const states: BranchStatus[] = ['green', 'yellow', 'red'];

    it('should log message that branch commit SHA not found', async () => {
      git.getBranchCommit.mockReturnValue(null);
      await gitlab.setBranchStatus({
        branchName: 'some-branch',
        context: 'some-context',
        description: 'some-description',
        state: 'green',
        url: 'some-url',
      });

      expect(logger.logger.warn).toHaveBeenCalledWith(
        'Failed to get the branch commit SHA',
      );
    });

    it('should log message that failed to retrieve commit pipeline', async () => {
      const scope = await initRepo();
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .reply(200, {});

      timers.setTimeout.mockImplementation(() => {
        throw new Error();
      });
      await gitlab.setBranchStatus({
        branchName: 'some-branch',
        context: 'some-context',
        description: 'some-description',
        state: 'green',
        url: 'some-url',
      });

      expect(logger.logger.warn).toHaveBeenCalledWith(
        'Failed to retrieve commit pipeline',
      );
    });

    it.each(states)('sets branch status %s', async (state) => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {});

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state,
          url: 'some-url',
        }),
      ).toResolve();
    });

    it.each(states)(
      'skips setting branch status %s when RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE is set and no pipeline is found',
      async (state) => {
        vi.stubEnv('RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE', 'true');
        const scope = await initRepo();
        scope.get(mrListPath).reply(200, []);
        scope
          .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
          .times(3)
          .reply(200, {});

        await expect(
          gitlab.setBranchStatus({
            branchName: 'some-branch',
            context: 'some-context',
            description: 'some-description',
            state,
            url: 'some-url',
          }),
        ).toResolve();

        expect(logger.logger.debug).toHaveBeenCalledWith(
          'Skipping branch status update because no pipeline was found',
        );
      },
    );

    it('does not skip setting branch status when RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE is not true', async () => {
      vi.stubEnv('RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE', 'false');
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {});

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'green',
          url: 'some-url',
        }),
      ).toResolve();

      expect(logger.logger.debug).not.toHaveBeenCalledWith(
        'Skipping branch status update because no pipeline was found',
      );
    });

    it('sets branch status when RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE is true and pipeline is found', async () => {
      vi.stubEnv('RENOVATE_X_GITLAB_SKIP_STATUS_WITHOUT_PIPELINE', 'true');
      const scope = await initRepo();
      scope
        .post(
          `/api/v4/projects/some%2Frepo/statuses/${branchSha}`,
          (body: any): boolean => body.pipeline_id === 123,
        )
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .reply(200, { last_pipeline: { id: 123 } });

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'green',
          url: 'some-url',
        }),
      ).toResolve();

      expect(logger.logger.debug).not.toHaveBeenCalledWith(
        'Skipping branch status update because no pipeline was found',
      );
    });

    it('waits for 1000ms by default', async () => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {});

      await gitlab.setBranchStatus({
        branchName: 'some-branch',
        context: 'some-context',
        description: 'some-description',
        state: 'green',
        url: 'some-url',
      });

      expect(timers.setTimeout.mock.calls).toHaveLength(3);
      expect(timers.setTimeout.mock.calls[0][0]).toBe(1000);
    });

    it('set branch status with pipeline_id', async () => {
      const scope = await initRepo();
      scope
        .post(
          `/api/v4/projects/some%2Frepo/statuses/${branchSha}`,
          (body: any): boolean => body.pipeline_id === 123,
        )
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .reply(200, {})
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .reply(200, { last_pipeline: { id: 123 } });

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'green',
          url: 'some-url',
        }),
      ).toResolve();
    });

    it('waits for RENOVATE_X_GITLAB_BRANCH_STATUS_DELAY ms when set', async () => {
      const delay = 5000;
      const retry = 2;
      vi.stubEnv('RENOVATE_X_GITLAB_BRANCH_STATUS_DELAY', String(delay));

      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {});

      await gitlab.setBranchStatus({
        branchName: 'some-branch',
        context: 'some-context',
        description: 'some-description',
        state: 'green',
        url: 'some-url',
      });

      expect(timers.setTimeout.mock.calls).toHaveLength(retry + 1);
      expect(timers.setTimeout.mock.calls[0][0]).toBe(delay);

      expect(logger.logger.debug).toHaveBeenCalledWith(
        `Pipeline not yet created. Retrying 1`,
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        `Pipeline not yet created. Retrying 2`,
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        `Pipeline not yet created after 3 attempts`,
      );
    });

    it('do RENOVATE_X_GITLAB_BRANCH_STATUS_CHECK_ATTEMPTS attemps when set', async () => {
      const delay = 1000;
      const retry = 5;
      vi.stubEnv('RENOVATE_X_GITLAB_BRANCH_STATUS_CHECK_ATTEMPTS', `${retry}`);

      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, [])
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(retry + 1)
        .reply(200, {});

      await gitlab.setBranchStatus({
        branchName: 'some-branch',
        context: 'some-context',
        description: 'some-description',
        state: 'green',
        url: 'some-url',
      });

      expect(timers.setTimeout.mock.calls).toHaveLength(retry + 1);
      expect(timers.setTimeout.mock.calls[0][0]).toBe(delay);
    });

    it('ignores status transition error', async () => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {})
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(400, {
          message: 'Cannot transition status via :enqueue from :pending',
        });

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'green',
          url: 'some-url',
        }),
      ).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring status transition error',
      );
    });

    it('handles non-string error message', async () => {
      const scope = await initRepo();
      scope.get(mrListPath).reply(200, []);
      scope
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {})
        .post(`/api/v4/projects/some%2Frepo/statuses/${branchSha}`)
        .reply(400, { message: { base: ['Some validation error'] } });

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'green',
          url: 'some-url',
        }),
      ).toResolve();

      expect(logger.logger.warn).toHaveBeenCalledWith(
        'Failed to set branch status',
      );
    });

    it('sets branch status on the merged results pipeline', async () => {
      const scope = await initRepo();
      scope
        .get(`/api/v4/projects/some%2Frepo/repository/commits/${branchSha}`)
        .times(3)
        .reply(200, {})
        .post(
          `/api/v4/projects/some%2Frepo/statuses/${mergeRefSha}`,
          (body: any): boolean => body.pipeline_id === 456,
        )
        .reply(200, {})
        .get(
          `/api/v4/projects/some%2Frepo/repository/commits/${branchSha}/statuses`,
        )
        .reply(200, []);
      mockBranchMr(scope, {
        sha: branchSha,
        head_pipeline: {
          id: 456,
          status: 'running',
          sha: mergeRefSha,
          source: 'merge_request_event',
        },
      });

      await expect(
        gitlab.setBranchStatus({
          branchName: 'some-branch',
          context: 'some-context',
          description: 'some-description',
          state: 'red',
          url: 'some-url',
        }),
      ).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Setting branch status on merged results pipeline 456',
      );
    });
  });

  describe('findIssue()', () => {
    it('returns null if no issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ]);
      const res = await gitlab.findIssue('title-3');
      expect(res).toBeNull();
    });

    it('finds issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .get('/api/v4/projects/undefined/issues/2')
        .reply(200, { description: 'new-content' });
      const res = await gitlab.findIssue('title-2');
      expect(res).not.toBeNull();
    });
  });

  describe('ensureIssue()', () => {
    it('creates issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .post('/api/v4/projects/undefined/issues')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'new-title',
        body: 'new-content',
      });
      expect(res).toBe('created');
    });

    it('sets issue labels', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/issues')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'new-title',
        body: 'new-content',
        labels: ['Renovate', 'Maintenance'],
      });
      expect(res).toBe('created');
    });

    it('updates issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .get('/api/v4/projects/undefined/issues/2')
        .reply(200, { description: 'new-content' })
        .put('/api/v4/projects/undefined/issues/2')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'title-2',
        body: 'newer-content',
      });
      expect(res).toBe('updated');
    });

    it('updates issue with labels', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .get('/api/v4/projects/undefined/issues/2')
        .reply(200, { description: 'new-content' })
        .put('/api/v4/projects/undefined/issues/2')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'title-2',
        body: 'newer-content',
        labels: ['Renovate', 'Maintenance'],
      });
      expect(res).toBe('updated');
    });

    it('skips update if unchanged', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .get('/api/v4/projects/undefined/issues/2')
        .reply(200, { description: 'newer-content' });
      const res = await gitlab.ensureIssue({
        title: 'title-2',
        body: 'newer-content',
      });
      expect(res).toBeNull();
    });

    it('creates confidential issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .post('/api/v4/projects/undefined/issues')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'new-title',
        body: 'new-content',
        confidential: true,
      });
      expect(res).toBe('created');
    });

    it('updates confidential issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .get('/api/v4/projects/undefined/issues/2')
        .reply(200, { description: 'new-content' })
        .put('/api/v4/projects/undefined/issues/2')
        .reply(200);
      const res = await gitlab.ensureIssue({
        title: 'title-2',
        body: 'newer-content',
        labels: ['Renovate', 'Maintenance'],
        confidential: true,
      });
      expect(res).toBe('updated');
    });
  });

  describe('ensureIssueClosing()', () => {
    it('closes issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/issues?per_page=100&scope=created_by_me&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            title: 'title-1',
          },
          {
            iid: 2,
            title: 'title-2',
          },
        ])
        .put('/api/v4/projects/undefined/issues/2')
        .reply(200);
      await expect(gitlab.ensureIssueClosing('title-2')).toResolve();
    });
  });

  describe('addAssignees(issueNo, assignees)', () => {
    it('should add the given assignee to the issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users?username=someuser')
        .reply(200, [{ id: 123 }])
        .put('/api/v4/projects/undefined/merge_requests/42?assignee_ids[]=123')
        .reply(200);
      await expect(gitlab.addAssignees(42, ['someuser'])).toResolve();
    });

    it('should add the given assignees to the issue', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users?username=someuser')
        .reply(200, [{ id: 123 }])
        .get('/api/v4/users?username=someotheruser')
        .reply(200, [{ id: 124 }])
        .put(
          '/api/v4/projects/undefined/merge_requests/42?assignee_ids[]=123&assignee_ids[]=124',
        )
        .reply(200);
      await expect(
        gitlab.addAssignees(42, ['someuser', 'someotheruser']),
      ).toResolve();
    });

    it('should swallow error', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users?username=someuser')
        .replyWithError('some error')
        .get('/api/v4/users?username=someotheruser')
        .reply(200, [{ id: 124 }])
        .put('/api/v4/projects/undefined/merge_requests/42?assignee_ids[]=124')
        .replyWithError('some error');
      await expect(
        gitlab.addAssignees(42, ['someuser', 'someotheruser']),
      ).toResolve();
    });

    it('should log message for each assignee that could not be found', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users?username=someuser')
        .reply(200, [])
        .get('/api/v4/users?username=someotheruser')
        .reply(200, [{ id: 124 }])
        .put('/api/v4/projects/undefined/merge_requests/42?assignee_ids[]=124')
        .reply(200);
      await expect(
        gitlab.addAssignees(42, ['someuser', 'someotheruser']),
      ).toResolve();

      expect(logger.logger.warn).toHaveBeenCalledWith(
        {
          assignee: 'someuser',
        },
        'Failed to add assignee - could not get ID',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        {
          assignee: 'someuser',
          err: new Error(
            'User ID for the username: someuser could not be found.',
          ),
        },
        'getUserID() error',
      );
    });
  });

  describe('addReviewers(iid, reviewers)', () => {
    describe('13.8.0', () => {
      it('should not be supported in too low version', async () => {
        await initFakePlatform('13.8.0');
        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);

        expect(logger.logger.warn).toHaveBeenCalledWith(
          { version: '13.8.0' },
          'Adding reviewers is only available in GitLab 13.9 and onwards',
        );
      });
    });

    describe('13.9.0', () => {
      beforeEach(async () => {
        await initFakePlatform('13.9.0');
      });

      const existingReviewers = [
        { id: 1, username: 'foo' },
        { id: 2, username: 'bar' },
      ];

      it('should fail to get existing reviewers', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(404);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
      });

      it('should not fail if some reviewers are unknown', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(200, [{ id: 10 }])
          .get('/api/v4/users?username=someotheruser')
          .reply(404)
          .get('/api/v4/groups/someotheruser/members')
          .reply(404)
          .put('/api/v4/projects/undefined/merge_requests/42', {
            reviewer_ids: [1, 2, 10],
          })
          .reply(200);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
      });

      it('should warn and return early if new reviewers IDs could be fetched', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(404)
          .get('/api/v4/groups/someuser/members')
          .reply(404)
          .get('/api/v4/users?username=someotheruser')
          .reply(404)
          .get('/api/v4/groups/someotheruser/members')
          .reply(404);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
        expect(logger.logger.warn).toHaveBeenCalledWith(
          'Failed to get IDs of the new reviewers',
        );
      });

      it('should add gitlab group members as reviewers to MR', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(200, [{ id: 10 }])
          .get('/api/v4/users?username=somegroup')
          .reply(404)
          .get('/api/v4/groups/somegroup/members')
          .reply(200, [{ id: 11 }, { id: 12 }])
          .put('/api/v4/projects/undefined/merge_requests/42', {
            reviewer_ids: [1, 2, 10, 11, 12],
          })
          .reply(200);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'somegroup']);
        expect(scope.isDone()).toBeTrue();
      });

      it('should fail to add reviewers to the MR', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(200, [{ id: 10 }])
          .get('/api/v4/users?username=someotheruser')
          .reply(200, [{ id: 15 }])
          .put('/api/v4/projects/undefined/merge_requests/42', {
            reviewer_ids: [1, 2, 10, 15],
          })
          .reply(404);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
      });

      it('should add the given reviewers to the MR', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(200, [{ id: 10 }])
          .get('/api/v4/users?username=someotheruser')
          .reply(200, [{ id: 15 }])
          .put('/api/v4/projects/undefined/merge_requests/42', {
            reviewer_ids: [1, 2, 10, 15],
          })
          .reply(200);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
      });

      it('should only add reviewers if necessary', async () => {
        const scope = httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
          )
          .reply(200, { reviewers: existingReviewers })
          .get('/api/v4/users?username=someuser')
          .reply(200, [{ id: 1 }])
          .get('/api/v4/users?username=someotheruser')
          .reply(200, [{ id: 2 }])
          .put('/api/v4/projects/undefined/merge_requests/42')
          .reply(200);

        await gitlab.addReviewers(42, ['someuser', 'foo', 'someotheruser']);
        expect(scope.isDone()).toBeTrue();
      });
    });
  });

  describe('ensureComment', () => {
    it('add comment if not found', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [])
        .post('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200);
      await expect(
        gitlab.ensureComment({
          number: 42,
          topic: 'some-subject',
          content: 'some\ncontent',
        }),
      ).toResolve();
    });

    it('replaces PR only as a whole word', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [])
        .post('/api/v4/projects/some%2Frepo/merge_requests/42/notes', {
          body: '### Edited/Blocked MR\n\nPROMED.Core is in this MR, see other MRs',
        })
        .reply(200);
      await expect(
        gitlab.ensureComment({
          number: 42,
          topic: 'Edited/Blocked PR',
          content: 'PROMED.Core is in this PR, see other PRs',
        }),
      ).toResolve();
    });

    it('add updates comment if necessary', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [{ id: 1234, body: '### some-subject\n\nblablabla' }])
        .put('/api/v4/projects/some%2Frepo/merge_requests/42/notes/1234')
        .reply(200);
      await expect(
        gitlab.ensureComment({
          number: 42,
          topic: 'some-subject',
          content: 'some\ncontent',
        }),
      ).toResolve();
    });

    it('skips comment', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [{ id: 1234, body: '### some-subject\n\nsome\ncontent' }]);
      await expect(
        gitlab.ensureComment({
          number: 42,
          topic: 'some-subject',
          content: 'some\ncontent',
        }),
      ).toResolve();
    });

    it('handles comment with no description', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [{ id: 1234, body: '!merge' }]);
      await expect(
        gitlab.ensureComment({
          number: 42,
          topic: null,
          content: '!merge',
        }),
      ).toResolve();
    });
  });

  describe('ensureCommentRemoval', () => {
    it('deletes comment by topic if found', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [{ id: 1234, body: '### some-subject\n\nblablabla' }])
        .delete('/api/v4/projects/some%2Frepo/merge_requests/42/notes/1234')
        .reply(200);
      await expect(
        gitlab.ensureCommentRemoval({
          type: 'by-topic',
          number: 42,
          topic: 'some-subject',
        }),
      ).toResolve();
    });

    it('deletes comment by content if found', async () => {
      const scope = await initRepo();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_requests/42/notes')
        .reply(200, [{ id: 1234, body: 'some-body\n' }])
        .delete('/api/v4/projects/some%2Frepo/merge_requests/42/notes/1234')
        .reply(200);
      await expect(
        gitlab.ensureCommentRemoval({
          type: 'by-content',
          number: 42,
          content: 'some-body',
        }),
      ).toResolve();
    });
  });

  describe('findPr(branchName, prTitle, state)', () => {
    it('returns null if the source branch differs', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-b',
            target_branch: 'master',
            title: 'branch b pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
      });
      expect(res).toBeNull();
    });

    it('returns true if no title and all state', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'branch a pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
      });
      expect(res).toBeDefined();
    });

    it('returns true if not open', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'branch a pr',
            state: 'merged',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
        state: '!open',
      });
      expect(res).toBeDefined();
    });

    it('returns true if open and with title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'branch a pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
        prTitle: 'branch a pr',
        state: 'open',
      });
      expect(res).toBeDefined();
    });

    it('returns true with title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'branch a pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
        prTitle: 'branch a pr',
      });
      expect(res).toBeDefined();
    });

    it('returns true with draft prefix title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'Draft: branch a pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
        prTitle: 'branch a pr',
      });
      expect(res).toBeDefined();
    });

    it('returns true with deprecated draft prefix title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'WIP: branch a pr',
            state: 'opened',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      const res = await gitlab.findPr({
        branchName: 'branch-a',
        prTitle: 'branch a pr',
      });
      expect(res).toBeDefined();
    });

    it('finds pr from other authors', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?source_branch=branch&state=opened',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch',
            target_branch: 'master',
            title: 'branch a pr',
            state: 'opened',
            description: 'a merge request',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ]);
      await expect(
        gitlab.findPr({
          branchName: 'branch',
          state: 'open',
          includeOtherAuthors: true,
        }),
      ).resolves.toMatchObject({
        number: 1,
        sourceBranch: 'branch',
        state: 'open',
        title: 'branch a pr',
      });
    });

    it('returns null if no pr found - (includeOtherAuthors)', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?source_branch=branch&state=opened',
        )
        .reply(200, []);
      const pr = await gitlab.findPr({
        branchName: 'branch',
        state: 'open',
        includeOtherAuthors: true,
      });
      expect(pr).toBeNull();
    });
  });

  async function initPlatform(gitlabVersion: string) {
    httpMock
      .scope(gitlabApiHost)
      .get('/api/v4/user')
      .reply(200, {
        email: 'a@b.com',
        name: 'Renovate Bot',
      })
      .get('/api/v4/version')
      .reply(200, {
        version: gitlabVersion,
      });
    await gitlab.initPlatform({
      token: 'some-token',
      endpoint: undefined,
    });
  }

  describe('createPr(branchName, title, body)', () => {
    beforeEach(() => {
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '2');
      vi.stubEnv('RENOVATE_X_GITLAB_MERGE_REQUEST_DELAY', '100');
    });

    it('returns the PR', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        labels: null,
      });
      expect(pr).toMatchObject({
        number: 12345,
        title: 'some title',
        sourceBranch: 'some-branch',
        targetBranch: 'master',
      });
    });

    it('uses default branch', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        labels: [],
      });
      expect(pr).toMatchObject({
        number: 12345,
        title: 'some title',
        sourceBranch: 'some-branch',
        targetBranch: 'master',
      });
    });

    it('supports draftPR on < 13.2', async () => {
      await initPlatform('13.1.0-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'WIP: some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        draftPR: true,
      });
      expect(pr).toMatchObject({
        number: 12345,
        title: 'some title',
        sourceBranch: 'some-branch',
        targetBranch: 'master',
      });
    });

    it('supports draftPR on >= 13.2', async () => {
      await initPlatform('13.2.0-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'Draft: some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        draftPR: true,
      });
      expect(pr).toMatchObject({
        number: 12345,
        title: 'some title',
        sourceBranch: 'some-branch',
        targetBranch: 'master',
      });
    });

    it('auto-accepts the MR when requested', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });

      expect(timers.setTimeout.mock.calls).toMatchObject([[100], [400]]);
    });

    it('adds the MR to a merge train when merge trains are enabled on the project', async () => {
      await initPlatform('17.11.0-ee');
      const scope = await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: `https://gitlab.com/some/repo.git`,
          merge_trains_enabled: true,
        },
      );
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/some%2Frepo/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/some%2Frepo/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: { status: 'running' },
        })
        .post(
          '/api/v4/projects/some%2Frepo/merge_trains/merge_requests/12345',
          { auto_merge: true },
        )
        .reply(201);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('falls back to /merge endpoint when merge trains enabled but GitLab < 17.11', async () => {
      await initPlatform('17.10.0-ee');
      const scope = await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: `https://gitlab.com/some/repo.git`,
          merge_trains_enabled: true,
        },
      );
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/some%2Frepo/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/some%2Frepo/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: { status: 'running' },
        })
        .put('/api/v4/projects/some%2Frepo/merge_requests/12345/merge')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
      expect(logger.logger.once.warn).toHaveBeenCalledWith(
        { version: '17.10.0' },
        'Merge trains require GitLab 17.11.0 or later, falling back to /merge endpoint',
      );
    });

    it('retries the merge_trains endpoint on transient failure', async () => {
      await initPlatform('17.11.0-ee');
      const scope = await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: `https://gitlab.com/some/repo.git`,
          merge_trains_enabled: true,
        },
      );
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/some%2Frepo/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/some%2Frepo/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: { status: 'running' },
        })
        .post('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/12345')
        .reply(405, {})
        .post('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/12345')
        .reply(202);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('should parse merge_status attribute if detailed_merge_status is not set (on < 15.6)', async () => {
      await initPlatform('13.3.6-ee');
      const reply_body = {
        merge_status: 'pending',
      };
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(405, {})
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200, {});
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '3');
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        platformPrOptions: {
          usePlatformAutomerge: true,
        },
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 1',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 2',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 3',
      );
      expect(timers.setTimeout.mock.calls).toMatchObject([
        [100],
        [400],
        [900],
        [100],
      ]);
    });

    it('should parse detailed_merge_status attribute on >= 15.6', async () => {
      await initPlatform('15.6.0-ee');
      const reply_body = {
        detailed_merge_status: 'pending',
      };
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200, {});
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '3');
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        platformPrOptions: {
          usePlatformAutomerge: true,
        },
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 1',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 2',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 3',
      );
      expect(timers.setTimeout.mock.calls).toMatchObject([[100], [400], [900]]);
    });

    it.each`
      attempts     | legacyAttempts | warnsDeprecation
      ${'3'}       | ${undefined}   | ${false}
      ${undefined} | ${'3'}         | ${true}
      ${'3'}       | ${'1'}         | ${false}
    `(
      'uses $attempts/$legacyAttempts auto mergeable check attempts (warns deprecation: $warnsDeprecation)',
      async ({
        attempts,
        legacyAttempts,
        warnsDeprecation,
      }: {
        attempts: string | undefined;
        legacyAttempts: string | undefined;
        warnsDeprecation: boolean;
      }) => {
        await initPlatform('15.6.0-ee');
        const reply_body = {
          detailed_merge_status: 'pending',
        };
        httpMock
          .scope(gitlabApiHost)
          .get(
            '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
          )
          .reply(200, [])
          .post('/api/v4/projects/undefined/merge_requests')
          .reply(200, {
            id: 1,
            iid: 12345,
            title: 'some title',
            source_branch: 'some-branch',
            target_branch: 'master',
            description: 'the-body',
          })
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .times(3)
          .reply(200, reply_body)
          .put('/api/v4/projects/undefined/merge_requests/12345/merge')
          .reply(200, {});
        vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', attempts);
        vi.stubEnv(
          'RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS',
          legacyAttempts,
        );

        await gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          platformPrOptions: {
            usePlatformAutomerge: true,
          },
        });

        expect(timers.setTimeout.mock.calls).toMatchObject([
          [100],
          [400],
          [900],
        ]);
        expect(logger.logger.once.warn.mock.calls).toEqual(
          warnsDeprecation
            ? [
                [
                  'RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS is deprecated, use RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS instead',
                ],
              ]
            : [],
        );
      },
    );

    it('should retry auto merge creation on 405 method not allowed', async () => {
      await initPlatform('15.6.0-ee');
      const reply_body = {
        detailed_merge_status: 'pending',
      };
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(405, {})
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(405, {})
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200, {});
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '3');
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        platformPrOptions: {
          usePlatformAutomerge: true,
        },
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 1',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 2',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 3',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        expect.any(Object),
        'Automerge on PR creation failed. Retrying 1',
      );

      expect(logger.logger.debug).toHaveBeenCalledWith(
        expect.any(Object),
        'Automerge on PR creation failed. Retrying 2',
      );
      expect(timers.setTimeout.mock.calls).toMatchObject([
        [100],
        [400],
        [900],
        [100],
        [400],
      ]);
    });

    it('should not retry if MR is mergeable and pipeline is running', async () => {
      await initPlatform('15.6.0-ee');
      const reply_body = {
        detailed_merge_status: 'mergeable',
        pipeline: {
          status: 'running',
        },
      };
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, reply_body)
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200, {});
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        platformPrOptions: {
          usePlatformAutomerge: true,
        },
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
      expect(timers.setTimeout.mock.calls).toMatchObject([]);
    });

    it('raises with squash enabled when repository squash option is default_on', async () => {
      await initPlatform('14.0.0');

      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, {
          squash_option: 'default_on',
          default_branch: 'master',
          url: 'https://some-url',
        });
      await gitlab.initRepo({
        repository: 'some/repo',
      });
      httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        labels: null,
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('raises with squash enabled when repository squash option is always', async () => {
      await initPlatform('14.0.0');

      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .get('/api/v4/projects/some%2Frepo')
        .reply(200, {
          squash_option: 'always',
          default_branch: 'master',
          url: 'https://some-url',
        });
      await gitlab.initRepo({
        repository: 'some/repo',
      });
      httpMock
        .scope(gitlabApiHost)
        .post('/api/v4/projects/some%2Frepo/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        });
      const pr = await gitlab.createPr({
        sourceBranch: 'some-branch',
        targetBranch: 'master',
        prTitle: 'some-title',
        prBody: 'the-body',
        labels: null,
      });
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('adds approval rule to ignore all approvals', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('adds approval rule to ignore all approvals when platformAutomerge is false', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [
          {
            name: 'AnyApproverRule',
            rule_type: 'any_approver',
            id: 50005,
          },
        ])
        .put(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50005',
        )
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: false,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('will modify a rule of type any_approvers, if such a rule exists', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [
          {
            name: 'AnyApproverRule',
            rule_type: 'any_approver',
            id: 50005,
          },
        ])
        .put(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50005',
        )
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('will remove rules of type regular, if such rules exist', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [
          {
            name: 'RegularApproverRule',
            rule_type: 'regular',
            id: 50006,
          },
          {
            name: 'AnotherRegularApproverRule',
            rule_type: 'regular',
            id: 50007,
          },
        ])
        .delete(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50006',
        )
        .reply(200)
        .delete(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50007',
        )
        .reply(200)
        .post('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('does not try to remove "report_approver" and "code_owner" approval rules', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [
          {
            name: 'RegularApproverRule',
            rule_type: 'regular',
            id: 50006,
          },
          {
            name: 'AnotherRegularApproverRule',
            rule_type: 'regular',
            id: 50007,
          },
          {
            name: 'Coverage-Check',
            rule_type: 'report_approver',
            id: 50008,
          },
          {
            name: 'path/to/folder',
            rule_type: 'code_owner',
            id: 50009,
          },
        ])
        .delete(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50006',
        )
        .reply(200)
        .delete(
          '/api/v4/projects/undefined/merge_requests/12345/approval_rules/50007',
        )
        .reply(200)
        .post('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('does not try to create already existing approval rule', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [
          { name: 'renovateIgnoreApprovals', approvals_required: 0 },
        ]);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('silently ignores approval rules adding errors', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            id: 29626725,
            sha: '2be7ddb704c7b6b83732fdd5b9f09d5a397b5f8f',
            ref: 'patch-28',
            status: 'success',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests/12345/approval_rules')
        .replyWithError('Unknown');
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            usePlatformAutomerge: true,
            gitLabIgnoreApprovals: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('auto-approves when enabled', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          detailed_merge_status: 'mergeable',
          target_branch: 'master',
          description: 'the-body',
        })
        .post('/api/v4/projects/undefined/merge_requests/12345/approve')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            autoApprove: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('auto-approve with different user', async () => {
      await initPlatform('13.3.6-ee');
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_APPROVE_TOKEN', 'some-token');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .post('/api/v4/projects/undefined/merge_requests/12345/approve')
        .matchHeader('Authorization', 'Bearer some-token')
        .reply(200);
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            autoApprove: true,
          },
        }),
      ).resolves.toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        title: 'some title',
      });
    });

    it('should swallow an error on auto-approve', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [])
        .post('/api/v4/projects/undefined/merge_requests')
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some title',
          source_branch: 'some-branch',
          target_branch: 'master',
          description: 'the-body',
        })
        .post('/api/v4/projects/undefined/merge_requests/12345/approve')
        .replyWithError('some error');
      await expect(
        gitlab.createPr({
          sourceBranch: 'some-branch',
          targetBranch: 'master',
          prTitle: 'some-title',
          prBody: 'the-body',
          labels: [],
          platformPrOptions: {
            autoApprove: true,
          },
        }),
      ).toResolve();
    });
  });

  describe('getPr(prNo)', () => {
    it('returns the PR', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'do something',
          description: 'a merge request',
          state: 'merged',
          created_at: '2025-05-19T12:00:00.000Z',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignees: [],
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        state: 'merged',
        targetBranch: 'master',
        title: 'do something',
      });
      expect(pr?.hasAssignees).toBeFalse();
    });

    it('removes draft prefix from returned title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'Draft: do something',
          description: 'a merge request',
          state: 'merged',
          created_at: '2025-05-19T12:00:00.000Z',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignees: [],
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toMatchObject({
        isDraft: true,
        number: 12345,
        title: 'do something',
      });
    });

    it('removes deprecated draft prefix from returned title', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'WIP: do something',
          description: 'a merge request',
          state: 'merged',
          created_at: '2025-05-19T12:00:00.000Z',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignees: [],
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toMatchObject({
        isDraft: true,
        number: 12345,
        title: 'do something',
      });
    });

    it('returns the mergeable PR', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'do something',
          description: 'a merge request',
          state: 'open',
          created_at: '2025-05-19T12:00:00.000Z',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignee: {
            id: 1,
          },
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        state: 'open',
        targetBranch: 'master',
        title: 'do something',
      });
      expect(pr?.hasAssignees).toBeTrue();
    });

    it('returns the PR with nonexisting branch', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'do something',
          description: 'a merge request',
          state: 'open',
          created_at: '2025-05-19T12:00:00.000Z',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 2,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignees: [
            {
              id: 1,
            },
          ],
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toMatchObject({
        number: 12345,
        sourceBranch: 'some-branch',
        state: 'open',
        targetBranch: 'master',
        title: 'do something',
      });
      expect(pr?.hasAssignees).toBeTrue();
    });

    it('returns the PR with reviewers', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/12345?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'do something',
          description: 'a merge request',
          state: 'merged',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          assignees: [],
          reviewers: [
            { id: 1, username: 'foo' },
            { id: 2, username: 'bar' },
          ],
        });
      const pr = await gitlab.getPr(12345);
      expect(pr).toEqual({
        bodyStruct: {
          hash: '23f41dbec0785a6c77457dd6ebf99ae5970c5fffc9f7a8ad7f66c1b8eeba5b90',
        },
        hasAssignees: false,
        headPipelineStatus: undefined,
        headPipelineSha: undefined,
        labels: undefined,
        number: 12345,
        reviewers: ['foo', 'bar'],
        sha: undefined,
        sourceBranch: 'some-branch',
        state: 'merged',
        targetBranch: 'master',
        title: 'do something',
      });
    });
  });

  describe('updatePr(prNo, title, body)', () => {
    it('updates the PR', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'branch a pr',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            state: 'opened',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'master',
          title: 'title',
          detailed_merge_status: 'mergeable',
          description: 'body',
          state: 'opened',
        });
      await expect(
        gitlab.updatePr({ number: 1, prTitle: 'title', prBody: 'body' }),
      ).toResolve();
    });

    it('retains draft status when draft uses current prefix', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'Draft: foo',
            description: 'a merge request',
            detailed_merge_status: 'mergeable',
            state: 'opened',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'master',
          title: 'Draft: title',
          detailed_merge_status: 'mergeable',
          description: 'body',
          state: 'opened',
        });
      await expect(
        gitlab.updatePr({ number: 1, prTitle: 'title', prBody: 'body' }),
      ).toResolve();
    });

    it('retains draft status when draft uses deprecated prefix', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'master',
            title: 'WIP: foo',
            description: 'a merge request',
            state: 'opened',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'master',
          title: 'WIP: title',
          detailed_merge_status: 'mergeable',
          description: 'body',
          state: 'opened',
        });
      await expect(
        gitlab.updatePr({ number: 1, prTitle: 'title', prBody: 'body' }),
      ).toResolve();
    });

    it('updates target branch of the PR', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'branch-new',
            title: 'branch a pr',
            description: 'a merge request',
            state: 'opened',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          title: 'branch a pr',
          description: 'body',
          state: 'opened',
          detailed_merge_status: 'mergeable',
          target_branch: 'branch-new',
          created_at: '2025-05-19T12:00:00.000Z',
        });
      await expect(
        gitlab.updatePr({
          number: 1,
          prTitle: 'title',
          prBody: 'body',
          targetBranch: 'branch-new',
        }),
      ).toResolve();
    });

    it('auto-approves when enabled', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'branch-b',
            title: 'branch a pr',
            description: 'a merge request',
            state: 'opened',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'branch-b',
          title: 'title',
          description: 'body',
          detailed_merge_status: 'mergeable',
          state: 'opened',
          created_at: '2025-05-19T12:00:00.000Z',
        })
        .post('/api/v4/projects/undefined/merge_requests/1/approve')
        .reply(200);
      await expect(
        gitlab.updatePr({
          number: 1,
          prTitle: 'title',
          prBody: 'body',
          platformPrOptions: {
            autoApprove: true,
          },
        }),
      ).toResolve();
    });

    it('closes the PR', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'branch-b',
            title: 'branch a pr',
            description: 'a merge request',
            state: 'opened',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'branch-b',
          title: 'title',
          description: 'a merge requbody',
          detailed_merge_status: 'mergeable',
          state: 'closed',
          created_at: '2025-05-19T12:00:00.000Z',
        });
      await expect(
        gitlab.updatePr({
          number: 1,
          prTitle: 'title',
          prBody: 'body',
          state: 'closed',
        }),
      ).toResolve();
    });

    it('adds and removes labels', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests?per_page=100&order_by=updated_at&sort=desc&scope=created_by_me',
        )
        .reply(200, [
          {
            iid: 1,
            source_branch: 'branch-a',
            target_branch: 'branch-b',
            title: 'branch a pr',
            description: 'a merge request',
            state: 'opened',
            detailed_merge_status: 'mergeable',
            created_at: '2025-05-19T12:00:00.000Z',
            updated_at: '2025-05-19T12:00:00.000Z',
          },
        ])
        .put('/api/v4/projects/undefined/merge_requests/1')
        .reply(200, {
          iid: 1,
          source_branch: 'branch-a',
          target_branch: 'branch-b',
          title: 'title',
          description: 'body',
          detailed_merge_status: 'mergeable',
          state: 'opened',
          created_at: '2025-05-19T12:00:00.000Z',
        });
      await expect(
        gitlab.updatePr({
          number: 1,
          prTitle: 'title',
          prBody: 'body',
          state: 'open',
          addLabels: ['new_label'],
          removeLabels: ['old_label'],
        }),
      ).toResolve();
    });
  });

  describe('reattemptPlatformAutomerge(number, platformPrOptions)', () => {
    const pr = {
      number: 12345,
      platformPrOptions: {
        usePlatformAutomerge: true,
      },
    };

    it('should set automatic merge', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          pipeline: {
            status: 'running',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200);

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).toHaveBeenLastCalledWith(
        'PR platform automerge re-attempted...prNo: 12345',
      );
    });

    it('should skip retries when merge_when_pipeline_succeeds is already enabled', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'ci_must_pass',
          merge_when_pipeline_succeeds: true,
          pipeline: {
            status: 'failed',
          },
        });

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping automerge retry - merge_when_pipeline_succeeds already enabled',
      );
    });

    describe('with pushed sha', () => {
      const pushedSha = fakeSha('pushed');
      const oldSha = fakeSha('old');
      const shaPr = { ...pr, sha: pushedSha };

      it('re-enables automerge for the pushed commit when already enabled', async () => {
        await initPlatform('18.0.0');
        httpMock
          .scope(gitlabApiHost)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, {
            sha: pushedSha,
            detailed_merge_status: 'ci_still_running',
            merge_when_pipeline_succeeds: true,
            pipeline: {
              status: 'running',
            },
          })
          .put('/api/v4/projects/undefined/merge_requests/12345/merge', {
            should_remove_source_branch: true,
            merge_when_pipeline_succeeds: true,
            sha: pushedSha,
          })
          .reply(200);

        await expect(gitlab.reattemptPlatformAutomerge?.(shaPr)).toResolve();

        expect(logger.logger.debug).not.toHaveBeenCalledWith(
          'Skipping automerge retry - merge_when_pipeline_succeeds already enabled',
        );
      });

      it('adds the pushed commit to the merge train', async () => {
        await initPlatform('18.0.0');
        const scope = await initRepo(
          { repository: 'some/repo' },
          {
            default_branch: 'master',
            http_url_to_repo: `https://gitlab.com/some/repo.git`,
            merge_trains_enabled: true,
          },
        );
        scope
          .get('/api/v4/projects/some%2Frepo/merge_requests/12345')
          .reply(200, {
            sha: pushedSha,
            detailed_merge_status: 'ci_still_running',
            merge_when_pipeline_succeeds: true,
            pipeline: {
              status: 'running',
            },
          })
          .post(
            '/api/v4/projects/some%2Frepo/merge_trains/merge_requests/12345',
            { auto_merge: true, sha: pushedSha },
          )
          .reply(201);

        await expect(gitlab.reattemptPlatformAutomerge?.(shaPr)).toResolve();
      });

      it('waits until the merge request is at the pushed commit', async () => {
        await initPlatform('18.0.0');
        httpMock
          .scope(gitlabApiHost)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, {
            sha: oldSha,
            detailed_merge_status: 'mergeable',
            merge_when_pipeline_succeeds: true,
            pipeline: {
              status: 'failed',
            },
          })
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, {
            sha: pushedSha,
            detailed_merge_status: 'ci_still_running',
            merge_when_pipeline_succeeds: false,
            pipeline: {
              status: 'running',
            },
          })
          .put('/api/v4/projects/undefined/merge_requests/12345/merge', {
            should_remove_source_branch: true,
            merge_when_pipeline_succeeds: true,
            sha: pushedSha,
          })
          .reply(200);

        await expect(gitlab.reattemptPlatformAutomerge?.(shaPr)).toResolve();

        expect(logger.logger.debug).toHaveBeenCalledWith(
          `MR !12345 not yet at pushed commit ${pushedSha}. Retrying 1`,
        );
        expect(timers.setTimeout.mock.calls).toMatchObject([[250]]);
      });

      it('skips when the merge request never reaches the pushed commit and automerge is enabled', async () => {
        vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '2');
        await initPlatform('18.0.0');
        httpMock
          .scope(gitlabApiHost)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .times(2)
          .reply(200, {
            sha: oldSha,
            detailed_merge_status: 'mergeable',
            merge_when_pipeline_succeeds: true,
            pipeline: {
              status: 'failed',
            },
          });

        await expect(gitlab.reattemptPlatformAutomerge?.(shaPr)).toResolve();

        expect(logger.logger.debug).toHaveBeenCalledWith(
          `MR !12345 did not reach pushed commit ${pushedSha}`,
        );
        expect(logger.logger.debug).toHaveBeenCalledWith(
          'Skipping automerge retry - merge_when_pipeline_succeeds already enabled',
        );
      });

      it('enables automerge without sha when the merge request never reaches the pushed commit', async () => {
        vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPTS', '1');
        await initPlatform('18.0.0');
        httpMock
          .scope(gitlabApiHost)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, {
            sha: oldSha,
            detailed_merge_status: 'mergeable',
            merge_when_pipeline_succeeds: false,
            pipeline: {
              status: 'running',
            },
          })
          .put('/api/v4/projects/undefined/merge_requests/12345/merge', {
            should_remove_source_branch: true,
            merge_when_pipeline_succeeds: true,
          })
          .reply(200);

        await expect(gitlab.reattemptPlatformAutomerge?.(shaPr)).toResolve();

        expect(logger.logger.debug).toHaveBeenCalledWith(
          `MR !12345 did not reach pushed commit ${pushedSha}`,
        );
      });
    });

    it.each`
      ref
      ${'refs/heads/renovate/foo'}
      ${'refs/merge-requests/12345/head'}
    `(
      'should not set automatic merge while the $ref pipeline belongs to a previous commit',
      async ({ ref }) => {
        await initPlatform('13.3.6-ee');
        const reply_body = {
          merge_status: 'can_be_merged',
          sha: 'new-sha',
          pipeline: {
            status: 'failed',
            sha: 'old-sha',
            ref,
          },
        };
        httpMock
          .scope(gitlabApiHost)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, reply_body)
          .get('/api/v4/projects/undefined/merge_requests/12345')
          .reply(200, reply_body);
        vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS', '2');

        await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

        expect(logger.logger.debug).toHaveBeenCalledWith(
          { mrSha: 'new-sha', pipelineSha: 'old-sha' },
          'Skipping platform automerge - MR pipeline is not for the latest commit',
        );
      },
    );

    it('should wait for the pipeline of the latest commit before setting automatic merge', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          sha: 'new-sha',
          pipeline: {
            status: 'failed',
            sha: 'old-sha',
            ref: 'refs/merge-requests/12345/head',
          },
        })
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          sha: 'new-sha',
          pipeline: {
            status: 'running',
            sha: 'new-sha',
            ref: 'refs/merge-requests/12345/head',
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200);

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 1',
      );
    });

    it.each`
      ref
      ${'refs/merge-requests/12345/merge'}
      ${'refs/merge-requests/12345/train'}
    `('should set automatic merge for $ref pipelines', async ({ ref }) => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          sha: 'head-sha',
          pipeline: {
            status: 'running',
            sha: 'merge-ref-sha',
            ref,
          },
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200);

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).not.toHaveBeenCalledWith(
        expect.anything(),
        'Skipping platform automerge - MR pipeline is not for the latest commit',
      );
    });

    it('should not treat a merge ref of another MR as merged results pipeline', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          sha: 'head-sha',
          pipeline: {
            status: 'running',
            sha: 'merge-ref-sha',
            ref: 'refs/merge-requests/1234/merge',
          },
        });
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS', '1');

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        { mrSha: 'head-sha', pipelineSha: 'merge-ref-sha' },
        'Skipping platform automerge - MR pipeline is not for the latest commit',
      );
    });

    it('should not treat a null pipeline as outdated', async () => {
      await initPlatform('13.3.6-ee');
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/merge_requests/12345')
        .reply(200, {
          merge_status: 'can_be_merged',
          sha: 'head-sha',
          pipeline: null,
        })
        .put('/api/v4/projects/undefined/merge_requests/12345/merge')
        .reply(200);
      vi.stubEnv('RENOVATE_X_GITLAB_AUTO_MERGEABLE_CHECK_ATTEMPS', '1');

      await expect(gitlab.reattemptPlatformAutomerge?.(pr)).toResolve();

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'PR not yet in mergeable state. Retrying 1',
      );
      expect(logger.logger.debug).not.toHaveBeenCalledWith(
        expect.anything(),
        'Skipping platform automerge - MR pipeline is not for the latest commit',
      );
    });
  });

  describe('isPrInMergeQueue', () => {
    async function initRepoWithMergeTrains(): Promise<httpMock.Scope> {
      return await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_trains_enabled: true,
        },
      );
    }

    it('returns false if merge trains are disabled', async () => {
      await initRepo();
      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeFalse();
    });

    it('returns true if the MR is waiting on the merge train', async () => {
      const scope = await initRepoWithMergeTrains();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(200, { status: 'idle' });
      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeTrue();
    });

    it('returns false if the MR was already merged by the merge train', async () => {
      const scope = await initRepoWithMergeTrains();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(200, { status: 'merged' });
      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeFalse();
    });

    it('returns false and logs if the response is malformed', async () => {
      const scope = await initRepoWithMergeTrains();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(200, { status: 'unknown' });

      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeFalse();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { err: expect.any(Error) },
        'Failed to fetch merge train status',
      );
    });

    it('returns false if the MR is not on the merge train', async () => {
      const scope = await initRepoWithMergeTrains();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(404);
      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeFalse();
      expect(logger.logger.debug).not.toHaveBeenCalledWith(
        { err: expect.any(Error) },
        'Failed to fetch merge train status',
      );
    });

    it('returns false and logs on other errors', async () => {
      const scope = await initRepoWithMergeTrains();
      scope
        .get('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(500);
      await expect(gitlab.isPrInMergeQueue(1)).resolves.toBeFalse();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { err: expect.any(Error) },
        'Failed to fetch merge train status',
      );
    });
  });

  describe('mergePr(pr)', () => {
    it('merges the PR', async () => {
      httpMock
        .scope(gitlabApiHost)
        .put('/api/v4/projects/undefined/merge_requests/1/merge')
        .reply(200);
      await expect(
        gitlab.mergePr({
          id: 1,
        }),
      ).resolves.toBeTrue();
    });

    it('adds the MR to the merge train when merge trains are enabled', async () => {
      const scope = await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_trains_enabled: true,
        },
      );
      scope
        .post('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(201);
      await expect(
        gitlab.mergePr({
          id: 1,
        }),
      ).resolves.toBeTrue();
    });

    it('returns false if adding the MR to the merge train fails', async () => {
      const scope = await initRepo(
        { repository: 'some/repo' },
        {
          default_branch: 'master',
          http_url_to_repo: null,
          merge_trains_enabled: true,
        },
      );
      scope
        .post('/api/v4/projects/some%2Frepo/merge_trains/merge_requests/1')
        .reply(403);
      await expect(
        gitlab.mergePr({
          id: 1,
        }),
      ).resolves.toBeFalse();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { err: expect.any(Error) },
        'Failed to add MR to the merge train',
      );
    });
  });

  const prBody = `https://github.com/foo/bar/issues/5 plus also [a link](https://github.com/foo/bar/issues/5

  Pull Requests are the best, here are some PRs.

  ## Open

These updates have all been created already. To force a retry/rebase of any, click on a checkbox below.

 - [ ] <!-- rebase-branch=renovate/major-got-packages -->[build(deps): update got packages (major)](../pull/2433) (\`gh-got\`, \`gl-got\`, \`got\`)
`;

  describe('massageMarkdown(input)', () => {
    it('strips invalid unicode null characters', () => {
      expect(
        gitlab.massageMarkdown(
          "The source contains 'Ruby\u0000' at: 2.7.6.219",
        ),
      ).toBe("The source contains 'Ruby' at: 2.7.6.219");
    });

    it('replaces PR with MR including pluralization', () => {
      expect(
        gitlab.massageMarkdown(
          'A Pull Request is a PR, multiple Pull Requests are PRs.',
        ),
      ).toBe('A Merge Request is a MR, multiple Merge Requests are MRs.');
    });

    it('replaces PR reference with MR reference', () => {
      expect(
        gitlab.massageMarkdown('See the following PR: #123 for more details'),
      ).toBe('See the following MR: !123 for more details');
    });

    it('replaces PR relative link with MR reference', () => {
      expect(
        gitlab.massageMarkdown(
          'See the following PR: [abc](../pull/123) for more details',
        ),
      ).toBe('See the following MR: [abc](!123) for more details');
    });

    it('replaces issues relative link with issue reference', () => {
      expect(
        gitlab.massageMarkdown(
          'Check the [Dependency Dashboard](../issues/123) for more information.',
        ),
      ).toBe('Check the [Dependency Dashboard](#123) for more information.');
    });

    it('avoids false positives when replacing PR with MR', () => {
      const nothingToReplace = 'PROCESSING APPROPRIATE SUPPRESS NOPR';
      expect(gitlab.massageMarkdown(nothingToReplace)).toBe(nothingToReplace);
    });

    it('returns updated pr body', async () => {
      await initFakePlatform('13.4.0');
      const body = gitlab.massageMarkdown(prBody);
      // PR wording and links become MR wording and links
      expect(body).toContain('Merge Requests are the best, here are some MRs.');
      expect(body).not.toContain('Pull Requests');
      expect(body).not.toContain('PRs');
      expect(body).toContain(
        '- [ ] <!-- rebase-branch=renovate/major-got-packages -->[build(deps): update got packages (major)](!2433) (`gh-got`, `gl-got`, `got`)',
      );
      expect(body).not.toContain('../pull/2433');
      // the rest is left alone
      expect(body).toStartWith(
        'https://github.com/foo/bar/issues/5 plus also [a link](https://github.com/foo/bar/issues/5',
      );
      expect(body).toContain('## Open');
      expect(body).toContain(
        'These updates have all been created already. To force a retry/rebase of any, click on a checkbox below.',
      );
      expect(prBodyModule.smartTruncate).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        expect.any(Number),
      );
    });

    it('truncates description if too low API version', async () => {
      await initFakePlatform('13.3.0');
      gitlab.massageMarkdown(prBody);
      expect(prBodyModule.smartTruncate).toHaveBeenCalledTimes(1);
      expect(prBodyModule.smartTruncate).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        25000,
      );
    });

    it('truncates description for API version gt 13.4', async () => {
      await initFakePlatform('13.4.1');
      gitlab.massageMarkdown(prBody);
      expect(prBodyModule.smartTruncate).toHaveBeenCalledTimes(1);
      expect(prBodyModule.smartTruncate).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        1000000,
      );
    });
  });

  describe('deleteLabel(issueNo, label)', () => {
    it('should delete the label', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get(
          '/api/v4/projects/undefined/merge_requests/42?include_diverged_commits_count=1',
        )
        .reply(200, {
          id: 1,
          iid: 12345,
          title: 'some change',
          description: 'a merge request',
          state: 'merged',
          merge_status: 'cannot_be_merged',
          diverged_commits_count: 5,
          source_branch: 'some-branch',
          target_branch: 'master',
          labels: ['foo', 'renovate', 'rebase'],
        })
        .put('/api/v4/projects/undefined/merge_requests/42')
        .reply(200);
      await expect(gitlab.deleteLabel(42, 'rebase')).toResolve();
    });
  });

  describe('getJsonFile()', () => {
    it('returns null', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json?ref=HEAD',
        )
        .reply(200, {
          content: '',
        });
      const res = await gitlab.getJsonFile('dir/file.json');
      expect(res).toBeNull();
    });

    it('returns file content', async () => {
      const data = { foo: 'bar' };
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json?ref=HEAD',
        )
        .reply(200, {
          content: toBase64(JSON.stringify(data)),
        });
      const res = await gitlab.getJsonFile('dir/file.json');
      expect(res).toEqual(data);
    });

    it('returns file content in json5 format', async () => {
      const json5Data = `
        {
          // json5 comment
          foo: 'bar'
        }
        `;
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json5?ref=HEAD',
        )
        .reply(200, {
          content: toBase64(json5Data),
        });
      const res = await gitlab.getJsonFile('dir/file.json5');
      expect(res).toEqual({ foo: 'bar' });
    });

    it('returns file content from given repo', async () => {
      const data = { foo: 'bar' };
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/different%2Frepo/repository/files/dir%2Ffile.json?ref=HEAD',
        )
        .reply(200, {
          content: toBase64(JSON.stringify(data)),
        });
      const res = await gitlab.getJsonFile('dir/file.json', 'different%2Frepo');
      expect(res).toEqual(data);
    });

    it('returns file content from branch or tag', async () => {
      const data = { foo: 'bar' };
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json?ref=dev',
        )
        .reply(200, {
          content: toBase64(JSON.stringify(data)),
        });
      const res = await gitlab.getJsonFile(
        'dir/file.json',
        'some%2Frepo',
        'dev',
      );
      expect(res).toEqual(data);
    });

    it('throws on malformed JSON', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json?ref=HEAD',
        )
        .reply(200, {
          content: toBase64('!@#'),
        });
      await expect(gitlab.getJsonFile('dir/file.json')).rejects.toThrow(
        "JSON5: invalid character '!' at 1:1",
      );
    });

    it('throws on errors', async () => {
      const scope = await initRepo();
      scope
        .get(
          '/api/v4/projects/some%2Frepo/repository/files/dir%2Ffile.json?ref=HEAD',
        )
        .replyWithError('some error');
      await expect(gitlab.getJsonFile('dir/file.json')).rejects.toThrow(
        'some error',
      );
    });
  });

  describe('filterUnavailableUsers(users)', () => {
    it('filters users that are busy', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users/maria/status')
        .reply(200, {
          availability: 'busy',
        })
        .get('/api/v4/users/john/status')
        .reply(200, {
          availability: 'not_set',
        });
      const filteredUsers = await gitlab.filterUnavailableUsers?.([
        'maria',
        'john',
      ]);
      expect(filteredUsers).toEqual(['john']);
    });

    it('keeps users with missing availability', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users/maria/status')
        .reply(200, {});
      const filteredUsers = await gitlab.filterUnavailableUsers?.(['maria']);
      expect(filteredUsers).toEqual(['maria']);
    });

    it('keeps users with failing requests', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/users/maria/status')
        .reply(404);
      const filteredUsers = await gitlab.filterUnavailableUsers?.(['maria']);
      expect(filteredUsers).toEqual(['maria']);
    });
  });

  describe('expandGroupMembers(reviewersOrAssignees)', () => {
    it('expands group members for groups with members', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/groups/group-a/members')
        .reply(200, [{ username: 'maria' }, { username: 'jimmy' }])
        .get('/api/v4/groups/group-b/members')
        .reply(200, [{ username: 'john' }]);
      await expect(
        gitlab.expandGroupMembers?.(['u@email.com', '@group-a', '@group-b']),
      ).resolves.toEqual(['u@email.com', 'maria', 'jimmy', 'john']);
    });

    it('users are not expanded when 404', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/groups/john/members')
        .reply(404, { message: '404 Group Not Found' });
      await expect(gitlab.expandGroupMembers?.(['john'])).resolves.toEqual([
        'john',
      ]);
    });

    it('users are not expanded when non 404', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/groups/group/members')
        .reply(403, { message: '403 Authorization' });
      await expect(gitlab.expandGroupMembers?.(['@group'])).resolves.toEqual([
        'group',
      ]);

      expect(logger.logger.debug).toHaveBeenCalledWith(
        expect.any(Object),
        'Unable to fetch group',
      );
    });

    it('groups with no members expand into empty list', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/groups/group-c/members')
        .reply(200, []);
      await expect(gitlab.expandGroupMembers?.(['@group-c'])).resolves.toEqual(
        [],
      );
    });

    it('includes email in final result', async () => {
      await expect(
        gitlab.expandGroupMembers?.(['u@email.com']),
      ).resolves.toEqual(['u@email.com']);
    });

    it('expands a role handle into members holding exactly that role', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/members')
        .reply(200, [
          { username: 'dev-one', access_level: 30 },
          { username: 'maintainer', access_level: 40 },
          { username: 'dev-two', access_level: 30 },
          { username: 'owner', access_level: 50 },
        ]);
      await expect(
        gitlab.expandGroupMembers?.(['@@developer']),
      ).resolves.toEqual(['dev-one', 'dev-two']);
    });

    it('resolves roles, groups, emails and users together', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/members')
        .reply(200, [
          { username: 'alice', access_level: 40 },
          { username: 'bob', access_level: 30 },
        ])
        .get('/api/v4/groups/group-a/members')
        .reply(200, [{ username: 'maria' }])
        .get('/api/v4/groups/john/members')
        .reply(404, { message: '404 Group Not Found' });
      await expect(
        gitlab.expandGroupMembers?.([
          '@@maintainer',
          '@group-a',
          'u@email.com',
          'john',
        ]),
      ).resolves.toEqual(['alice', 'u@email.com', 'maria', 'john']);
    });

    it('swallows role member fetch errors', async () => {
      httpMock
        .scope(gitlabApiHost)
        .get('/api/v4/projects/undefined/members')
        .reply(403, { message: '403 Authorization' });
      await expect(
        gitlab.expandGroupMembers?.(['@@developer']),
      ).resolves.toEqual([]);

      expect(logger.logger.debug).toHaveBeenCalledWith(
        expect.any(Object),
        'Unable to fetch role members',
      );
    });
  });
});
