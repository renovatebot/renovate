import { logger } from '~test/util.ts';
import {
  REPOSITORY_CANNOT_FORK,
  REPOSITORY_FORKED,
  REPOSITORY_FORK_MISSING,
} from '../../constants/error-messages.ts';
import { getForkName, initForkMode, initForkRepo } from './fork-mode.ts';
import type {
  ForkModeParams,
  ForkRepo,
  LoadedRepo,
  PlatformForkMode,
  RepoResult,
} from './types.ts';

const fork: ForkRepo = {
  fullName: 'forked/repo',
  owner: 'forked',
  defaultBranch: 'main',
  sshUrl: 'git@github.com:forked/repo.git',
};

const params: ForkModeParams = {
  repository: 'some/repo',
  isFork: false,
  defaultBranch: 'master',
  defaultBranchSha: 'abc123',
  forkToken: 'token',
};

const loaded: LoadedRepo = {
  defaultBranch: 'master',
  isFork: false,
  repoFingerprint: 'fingerprint',
  defaultBranchSha: 'abc123',
  sshUrl: 'git@github.com:some/repo.git',
};

const repoResult: RepoResult = {
  defaultBranch: 'master',
  isFork: false,
  repoFingerprint: 'fingerprint',
};

function fakeOps(): PlatformForkMode {
  return {
    loadRepo: vi.fn().mockResolvedValue(loaded),
    initForkGit: vi.fn().mockResolvedValue(repoResult),
    listForks: vi.fn().mockResolvedValue([]),
    getTokenOwner: vi.fn().mockResolvedValue('me'),
    createFork: vi.fn().mockResolvedValue(fork),
    setForkDefaultBranch: vi.fn().mockResolvedValue(undefined),
  };
}

describe('modules/platform/fork-mode', () => {
  it('getForkName replaces the first slash', () => {
    expect(getForkName('some/repo')).toBe('some-_-repo');
  });

  it('rejects a fork target', async () => {
    const ops = fakeOps();

    await expect(
      initForkMode(ops, { ...params, isFork: true }),
    ).rejects.toThrow(REPOSITORY_FORKED);
    expect(ops.listForks).not.toHaveBeenCalled();
  });

  it('uses the fork found in forkOrg', async () => {
    const ops = fakeOps();
    vi.mocked(ops.listForks).mockResolvedValue([fork]);

    const result = await initForkMode(ops, { ...params, forkOrg: 'forked' });

    expect(result).toEqual(fork);
    expect(ops.getTokenOwner).not.toHaveBeenCalled();
  });

  it('falls back to the token owner when forkOrg has no fork', async () => {
    const ops = fakeOps();
    const ownFork: ForkRepo = { ...fork, fullName: 'me/repo', owner: 'me' };
    vi.mocked(ops.listForks).mockResolvedValue([fork, ownFork]);

    const result = await initForkMode(ops, {
      ...params,
      forkOrg: 'other-org',
    });

    expect(result).toEqual(ownFork);
    expect(ops.getTokenOwner).toHaveBeenCalledWith('token');
  });

  it('uses the fork owned by the token owner without forkOrg', async () => {
    const ops = fakeOps();
    const ownFork: ForkRepo = { ...fork, fullName: 'me/repo', owner: 'me' };
    vi.mocked(ops.listForks).mockResolvedValue([fork, ownFork]);

    const result = await initForkMode(ops, params);

    expect(result).toEqual(ownFork);
    expect(ops.listForks).toHaveBeenCalledWith('token', 'some/repo');
  });

  it('sets the default branch when the fork differs from the parent', async () => {
    const ops = fakeOps();
    vi.mocked(ops.listForks).mockResolvedValue([fork]);

    const result = await initForkMode(ops, { ...params, forkOrg: 'forked' });

    expect(result).toEqual(fork);
    expect(ops.setForkDefaultBranch).toHaveBeenCalledWith(
      'token',
      fork,
      'master',
      'abc123',
    );
  });

  it('does not set the default branch when it matches the parent', async () => {
    const ops = fakeOps();
    vi.mocked(ops.listForks).mockResolvedValue([
      { ...fork, defaultBranch: 'master' },
    ]);

    await initForkMode(ops, { ...params, forkOrg: 'forked' });

    expect(ops.setForkDefaultBranch).not.toHaveBeenCalled();
  });

  it('creates the fork when missing and forkCreation is enabled', async () => {
    const ops = fakeOps();

    const result = await initForkMode(ops, {
      ...params,
      forkOrg: 'forked',
      forkCreation: true,
    });

    expect(result).toEqual(fork);
    expect(ops.createFork).toHaveBeenCalledWith('token', 'some/repo', {
      forkOrg: 'forked',
      name: 'some-_-repo',
    });
  });

  it('throws when the fork is missing and forkCreation is disabled', async () => {
    const ops = fakeOps();

    await expect(initForkMode(ops, params)).rejects.toThrow(
      REPOSITORY_FORK_MISSING,
    );
    expect(ops.createFork).not.toHaveBeenCalled();
  });

  it('throws when the token owner cannot be determined', async () => {
    const ops = fakeOps();
    vi.mocked(ops.getTokenOwner).mockRejectedValue(new Error('unauthorized'));

    await expect(initForkMode(ops, params)).rejects.toThrow(
      REPOSITORY_CANNOT_FORK,
    );
  });

  describe('initForkRepo', () => {
    const repoParams = {
      repository: 'some/repo',
      forkToken: 'token',
      forkCreation: true,
      forkOrg: 'forked',
    };

    it('loads the target, resolves the fork and hands it to initForkGit', async () => {
      const ops = fakeOps();
      vi.mocked(ops.listForks).mockResolvedValue([fork]);

      const result = await initForkRepo(ops, repoParams);

      expect(result).toEqual(repoResult);
      expect(ops.loadRepo).toHaveBeenCalledWith(repoParams);
      expect(ops.setForkDefaultBranch).toHaveBeenCalledWith(
        'token',
        fork,
        'master',
        'abc123',
      );
      expect(ops.initForkGit).toHaveBeenCalledWith(repoParams, loaded, fork);
    });

    it('runs the steps in order: load, resolve the fork, then git init', async () => {
      const ops = fakeOps();
      vi.mocked(ops.listForks).mockResolvedValue([fork]);

      await initForkRepo(ops, repoParams);

      const loadOrder = vi.mocked(ops.loadRepo).mock.invocationCallOrder[0];
      const listOrder = vi.mocked(ops.listForks).mock.invocationCallOrder[0];
      const gitOrder = vi.mocked(ops.initForkGit).mock.invocationCallOrder[0];
      expect(loadOrder).toBeLessThan(listOrder);
      expect(listOrder).toBeLessThan(gitOrder);
    });

    it('does not reach initForkGit when the target is a fork', async () => {
      const ops = fakeOps();
      vi.mocked(ops.loadRepo).mockResolvedValue({
        ...loaded,
        isFork: true,
        parentRepo: 'parent/repo',
      });

      await expect(initForkRepo(ops, repoParams)).rejects.toThrow(
        REPOSITORY_FORKED,
      );
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Parent repo for this forked repo is parent/repo',
      );
      expect(ops.listForks).not.toHaveBeenCalled();
      expect(ops.initForkGit).not.toHaveBeenCalled();
    });

    it('does not reach initForkGit when the fork is missing', async () => {
      const ops = fakeOps();

      await expect(
        initForkRepo(ops, { ...repoParams, forkCreation: false }),
      ).rejects.toThrow(REPOSITORY_FORK_MISSING);
      expect(ops.initForkGit).not.toHaveBeenCalled();
    });
  });
});
