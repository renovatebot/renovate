import { logger, partial, platform, scm } from '~test/util.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import type { RenovateConfig } from '../../../../config/types.ts';
import type { Pr } from '../../../../modules/platform/types.ts';
import * as schedule from '../branch/schedule.ts';
import { tryBranchAutomerge } from './automerge.ts';

describe('workers/repository/update/branch/automerge', () => {
  describe('tryBranchAutomerge', () => {
    const isScheduledSpy = vi.spyOn(schedule, 'isScheduledNow');
    let config: RenovateConfig;

    beforeEach(() => {
      config = partial<RenovateConfig>();
      GlobalConfig.reset();
      isScheduledSpy.mockReturnValue(true);
    });

    it('returns false if not configured for automerge', async () => {
      config.automerge = false;
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'no automerge',
      );
    });

    it('returns false if automergeType is pr', async () => {
      config.automerge = true;
      config.automergeType = 'pr';
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'no automerge',
      );
    });

    it('returns false if off schedule', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      isScheduledSpy.mockReturnValueOnce(false);
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'off schedule',
      );
    });

    it('returns false if branch status is not success', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      platform.getBranchStatus.mockResolvedValueOnce('yellow');
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'no automerge',
      );
    });

    it('returns branch status error if branch status is failure', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      platform.getBranchStatus.mockResolvedValueOnce('red');
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'branch status error',
      );
    });

    it('returns false if PR exists', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      await expect(tryBranchAutomerge(config, partial<Pr>())).resolves.toBe(
        'automerge aborted - PR exists',
      );
    });

    it.each`
      reason                                     | message
      ${'unrelated histories'}                   | ${'fatal: refusing to merge unrelated histories'}
      ${'no fast-forward'}                       | ${'fatal: Not possible to fast-forward, aborting.'}
      ${'push behind remote'}                    | ${'hint: Updates were rejected because the tip of your current branch is behind'}
      ${'push after remote moved (fetch first)'} | ${'To https://example.com/org/repo.git\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone'}
      ${'ref update raced on the server'}        | ${'To https://example.com/org/repo.git\n!\trefs/heads/main:refs/heads/main\t[remote rejected] (incorrect old value provided)\nDone'}
      ${'ref update raced on git < 2.51'}        | ${"To https://example.com/org/repo.git\n!\trefs/heads/main:refs/heads/main\t[remote rejected] (failed to update ref)\nDone\nremote: error: cannot lock ref 'refs/heads/main': is at 3b7975165f but expected f2e84d085b"}
    `(
      'returns stale if the base branch moved: $reason',
      async ({ message }) => {
        config.automerge = true;
        config.automergeType = 'branch';
        config.baseBranch = 'main';
        platform.getBranchStatus.mockResolvedValueOnce('green');
        scm.mergeAndPush.mockRejectedValueOnce(new Error(message));

        const res = await tryBranchAutomerge(config, null);

        expect(res).toBe('stale');
        expect(logger.logger.info).toHaveBeenCalledWith(
          'Branch is not up to date - cannot automerge',
        );
      },
    );

    it('returns stale instead of falling back to the merge queue when the push lost a race', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'main';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      platform.isBranchMergeQueueEnabled.mockResolvedValueOnce(true);
      scm.mergeAndPush.mockRejectedValueOnce(
        new Error(
          '!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)',
        ),
      );

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('stale');
      expect(platform.isBranchMergeQueueEnabled).not.toHaveBeenCalled();
    });

    it('returns failed if the server refuses the ref update for another reason', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'main';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      scm.mergeAndPush.mockRejectedValueOnce(
        new Error(
          '!\trefs/heads/main:refs/heads/main\t[remote rejected] (failed to update ref)\nremote: error: unable to write file',
        ),
      );

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('failed');
    });

    it('aborts if the push is rejected and the base branch has a merge queue', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'test-branch';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      platform.isBranchMergeQueueEnabled.mockResolvedValueOnce(true);
      const err = new Error('Protected branch update failed');
      scm.mergeAndPush.mockRejectedValueOnce(err);

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('automerge aborted - merge queue');
      expect(platform.isBranchMergeQueueEnabled).toHaveBeenCalledWith(
        'test-branch',
      );
      expect(logger.logger.warn).toHaveBeenCalledWith(
        { baseBranch: 'test-branch', err },
        'automergeType=branch is not possible because the base branch only accepts changes through its merge queue - falling back to creating a PR. Set automergeType=pr instead, or allow Renovate to bypass the merge queue.',
      );
    });

    it('automerges if the base branch has a merge queue but the push is accepted', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'test-branch';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      platform.isBranchMergeQueueEnabled.mockResolvedValueOnce(true);

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('automerged');
      expect(scm.mergeAndPush).toHaveBeenCalledExactlyOnceWith(
        config.branchName,
      );
    });

    it('returns false if automerge fails', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'test-branch';
      platform.getBranchStatus.mockResolvedValueOnce('green');
      scm.mergeAndPush.mockImplementationOnce(() => {
        throw new Error('merge error');
      });

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('failed');
      expect(scm.checkoutBranch).toHaveBeenCalled();
    });

    it('returns true if automerge succeeds', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      config.baseBranch = 'test-branch';
      platform.getBranchStatus.mockResolvedValueOnce('green');

      const res = await tryBranchAutomerge(config, null);

      expect(res).toBe('automerged');
      expect(scm.checkoutBranch).toHaveBeenCalledExactlyOnceWith('test-branch');
    });

    it('returns true if automerge succeeds (dry-run)', async () => {
      config.automerge = true;
      config.automergeType = 'branch';
      GlobalConfig.set({ dryRun: 'full' });
      platform.getBranchStatus.mockResolvedValueOnce('green');
      await expect(tryBranchAutomerge(config, null)).resolves.toBe(
        'automerged',
      );
    });
  });
});
