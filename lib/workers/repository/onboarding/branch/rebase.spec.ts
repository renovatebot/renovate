import type { RenovateConfig } from '~test/util.ts';
import { scm } from '~test/util.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import { logger } from '../../../../logger/index.ts';
import * as memCache from '../../../../util/cache/memory/index.ts';
import { detectSemanticCommits } from '../../../../util/git/semantic.ts';
import { toSha256 } from '../../../../util/hash.ts';
import * as _config from './config.ts';
import { rebaseOnboardingBranch } from './rebase.ts';

const configModule = vi.mocked(_config);

vi.mock('../../../../util/git/semantic.ts');
vi.mock('./config.ts');

describe('workers/repository/onboarding/branch/rebase', () => {
  describe('rebaseOnboardingBranch()', () => {
    let config: RenovateConfig;
    const hash = 'hash';

    beforeEach(() => {
      vi.mocked(detectSemanticCommits).mockResolvedValue('disabled');
      GlobalConfig.set({
        localDir: '',
        onboardingConfigFileName: 'renovate.json',
        onboardingPrTitle: 'Configure Renovate',
        platform: 'github',
      });
      memCache.init();

      // using default options
      config = {
        semanticCommits: 'auto',
        semanticCommitScope: 'deps',
        semanticCommitType: 'chore',
        onboardingConfig: {
          $schema: 'https://docs.renovatebot.com/renovate-schema.json',
        },
        repository: 'some/repo',
      };
      configModule.getOnboardingConfigContents.mockResolvedValue('');
    });

    it('does nothing if branch is up to date', async () => {
      const contents = `${JSON.stringify(config.onboardingConfig, null, 2)}\n`;
      configModule.getOnboardingConfigContents.mockResolvedValueOnce(contents);
      await rebaseOnboardingBranch(config, toSha256(contents));
      expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
    });

    it('uses the detected commit convention for the message and title', async () => {
      vi.mocked(detectSemanticCommits).mockResolvedValueOnce('enabled');

      await rebaseOnboardingBranch(config, hash);

      expect(scm.commitAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'chore(deps): add renovate.json',
          prTitle: 'chore: Configure Renovate',
        }),
      );
      expect(detectSemanticCommits).toHaveBeenCalledTimes(1);
    });

    it('rebases onboarding branch', async () => {
      await rebaseOnboardingBranch(config, hash);
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'Configure Renovate',
      );
    });

    it('uses the onboardingConfigFileName if set', async () => {
      GlobalConfig.set({
        localDir: '',
        onboardingConfigFileName: '.github/renovate.json',
        onboardingPrTitle: 'Configure Renovate',
        platform: 'github',
      });
      await rebaseOnboardingBranch(config, hash);
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
      expect(scm.commitAndPush.mock.calls[0][0].message).toContain(
        '.github/renovate.json',
      );
      expect(scm.commitAndPush.mock.calls[0][0].files[0].path).toBe(
        '.github/renovate.json',
      );
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'Configure Renovate',
      );
    });

    it('falls back to "renovate.json" if onboardingConfigFileName is not set', async () => {
      GlobalConfig.set({
        localDir: '',
        onboardingPrTitle: 'Configure Renovate',
        platform: 'github',
      });
      await rebaseOnboardingBranch(config, hash);
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
      expect(scm.commitAndPush.mock.calls[0][0].message).toContain(
        'renovate.json',
      );
      expect(scm.commitAndPush.mock.calls[0][0].files[0].path).toBe(
        'renovate.json',
      );
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'Configure Renovate',
      );
    });

    it('handles a missing previous config hash', async () => {
      await rebaseOnboardingBranch(config, undefined);
      expect(scm.commitAndPush).toHaveBeenCalled();
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'Configure Renovate',
      );
    });

    it('does nothing if config hashes match', async () => {
      const contents = `${JSON.stringify(config.onboardingConfig, null, 2)}\n`;
      configModule.getOnboardingConfigContents.mockResolvedValueOnce(contents);
      await rebaseOnboardingBranch(config, toSha256(contents));
      expect(scm.commitAndPush).not.toHaveBeenCalled();
    });

    it('dryRun=full', async () => {
      GlobalConfig.set({ localDir: '', dryRun: 'full', platform: 'github' });
      await rebaseOnboardingBranch(config, hash);

      expect(logger.info).toHaveBeenCalledWith(
        'DRY-RUN: Would rebase files in onboarding branch',
      );
      expect(scm.commitAndPush).not.toHaveBeenCalled();
    });

    it('rebases onboarding branch on forgejo', async () => {
      GlobalConfig.set({
        localDir: '',
        onboardingConfigFileName: 'renovate.json',
        onboardingPrTitle: 'Configure Renovate',
        platform: 'forgejo',
      });
      await rebaseOnboardingBranch(config, hash);
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'Configure Renovate',
      );
    });

    it('applies the commitBody and commitTrailers values', async () => {
      await rebaseOnboardingBranch(
        {
          ...config,
          commitBody: 'Signed Off: {{{gitAuthor}}}',
          commitTrailers: ['Signed-off-by: {{{gitAuthor}}}'],
          gitAuthor: 'Bot <bot@botland.com>',
        },
        hash,
      );

      expect(scm.commitAndPush).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: 'Add renovate.json\n\nSigned Off: Bot <bot@botland.com>',
          trailers: ['Signed-off-by: Bot <bot@botland.com>'],
        }),
      );
    });

    it('uses semantic commit PR title when semanticCommits is enabled', async () => {
      GlobalConfig.set({
        localDir: '',
        onboardingPrTitle: 'Configure Renovate',
        platform: 'github',
      });
      await rebaseOnboardingBranch(
        {
          ...config,
          semanticCommits: 'enabled',
        },
        hash,
      );
      expect(scm.commitAndPush).toHaveBeenCalledTimes(1);
      expect(scm.commitAndPush.mock.calls[0][0].prTitle).toBe(
        'chore: Configure Renovate',
      );
    });

    // does not rebase on platforms that do not support html comments
    it.each`
      platform
      ${'azure'}
      ${'bitbucket'}
      ${'bitbucket-server'}
      ${'codecommit'}
    `('returns null for $platform', async ({ platform }) => {
      GlobalConfig.set({ platform, localDir: '' });
      const res = await rebaseOnboardingBranch(config, hash);
      expect(res).toBeNull();
      expect(scm.commitAndPush).not.toHaveBeenCalled();

      expect(logger.debug).toHaveBeenCalledWith(
        `Skipping rebase as ${platform} does not support html comments`,
      );
    });
  });
});
