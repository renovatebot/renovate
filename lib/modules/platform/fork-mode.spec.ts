import {
  REPOSITORY_CANNOT_FORK,
  REPOSITORY_FORKED,
  REPOSITORY_FORK_MISSING,
} from '../../constants/error-messages.ts';
import { getForkName, initForkMode } from './fork-mode.ts';
import type { ForkModeParams, ForkRepo, PlatformForkMode } from './types.ts';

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

function fakeOps(): PlatformForkMode {
  return {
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
});
