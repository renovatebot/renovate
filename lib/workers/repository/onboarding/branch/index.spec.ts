import { mock } from 'vitest-mock-extended';
import type { DefaultedRenovateConfig } from '~test/util.ts';
import { fakeSha, fs, git, platform, scm } from '~test/util.ts';
import { getConfigFileNames } from '../../../../config/app-strings.ts';
import { getConfig } from '../../../../config/defaults.ts';
import { GlobalConfig } from '../../../../config/global.ts';
import {
  REPOSITORY_DISABLED_BY_CONFIG,
  REPOSITORY_FORKED,
  REPOSITORY_NO_PACKAGE_FILES,
} from '../../../../constants/error-messages.ts';
import { logger } from '../../../../logger/index.ts';
import type { Pr } from '../../../../modules/platform/index.ts';
import * as memCache from '../../../../util/cache/memory/index.ts';
import * as _cache from '../../../../util/cache/repository/index.ts';
import type { RepoCacheData } from '../../../../util/cache/repository/types.ts';
import type { FileAddition } from '../../../../util/git/types.ts';
import { applyRepoConfigDefaults } from '../../init/defaults.ts';
import { OnboardingState } from '../common.ts';
import * as _config from './config.ts';
import { checkOnboardingBranch } from './index.ts';
import * as _onboardingCache from './onboarding-branch-cache.ts';
import * as _rebase from './rebase.ts';

const configModule: any = _config;

vi.mock('../../../../util/cache/repository/index.ts');
vi.mock('../../../../util/fs/index.ts');
vi.mock('./config.ts');
vi.mock('./rebase.ts');
vi.mock('./onboarding-branch-cache.ts');

const cache = vi.mocked(_cache);
const rebase = vi.mocked(_rebase);
const onboardingCache = vi.mocked(_onboardingCache);

const defaultSha = fakeSha('default-sha');
const onboardingSha = fakeSha('onboarding-sha');
const newOnboardingSha = fakeSha('new-onboarding-sha');

describe('workers/repository/onboarding/branch/index', () => {
  describe('checkOnboardingBranch', () => {
    let config: DefaultedRenovateConfig;

    beforeEach(() => {
      memCache.init();
      config = applyRepoConfigDefaults(getConfig());
      config.repository = 'some/repo';
      GlobalConfig.set({
        onboarding: true,
        onboardingBranch: config.onboardingBranch,
        requireConfig: config.requireConfig,
      });
      OnboardingState.prUpdateRequested = false;
      scm.getFileList.mockResolvedValue([]);
      cache.getCache.mockReturnValue({});
    });

    it('throws if no package files', async () => {
      await expect(checkOnboardingBranch(config)).rejects.toThrow(
        REPOSITORY_NO_PACKAGE_FILES,
      );
    });

    it("doesn't throw if there are no package files and onboardingNoDeps config option is set", async () => {
      GlobalConfig.set({
        onboardingBranch: config.onboardingBranch,
        onboardingNoDeps: 'enabled',
      });
      await expect(checkOnboardingBranch(config)).resolves.not.toThrow(
        REPOSITORY_NO_PACKAGE_FILES,
      );
    });

    it('throws if fork', async () => {
      config.isFork = true;
      await expect(checkOnboardingBranch(config)).rejects.toThrow(
        REPOSITORY_FORKED,
      );
    });

    it('throws if bot disabled', async () => {
      config.enabled = false;
      await expect(checkOnboardingBranch(config)).rejects.toThrow(
        REPOSITORY_DISABLED_BY_CONFIG,
      );
    });

    it.each`
      checkboxEnabled | expected
      ${true}         | ${true}
      ${false}        | ${false}
    `(
      'has default onboarding config' +
        '(config.onboardingRebaseCheckbox="$checkboxEnabled")',
      async ({ checkboxEnabled, expected }) => {
        config.onboardingRebaseCheckbox = checkboxEnabled;
        configModule.getOnboardingConfig.mockResolvedValue(
          config.onboardingConfig,
        );
        configModule.getOnboardingConfigContents.mockResolvedValue(
          '{\n' +
            '  "$schema": "https://docs.renovatebot.com/renovate-schema.json"\n' +
            '}\n',
        );
        scm.getFileList.mockResolvedValue(['package.json']);
        fs.findLocalSiblingOrParent.mockImplementation(
          (packageFile, configFile): Promise<string | null> => {
            if (packageFile === 'package.json' && configFile === '.npmrc') {
              return Promise.resolve('.npmrc');
            }
            return Promise.resolve(null);
          },
        );
        fs.readLocalFile.mockResolvedValue('{}');
        await checkOnboardingBranch(config);
        const file = scm.commitAndPush.mock.calls[0][0]
          .files[0] as FileAddition;
        const contents = file.contents?.toString();
        expect(contents).toBeJsonString();
        // TODO #22198
        expect(JSON.parse(contents!)).toEqual({
          $schema: 'https://docs.renovatebot.com/renovate-schema.json',
        });
        expect(OnboardingState.prUpdateRequested).toBe(expected);
      },
    );

    it('uses discovered onboarding config', async () => {
      configModule.getOnboardingConfig.mockResolvedValue({
        onboardingBranch: 'test',
      });
      configModule.getOnboardingConfigContents.mockResolvedValue(
        '{\n' +
          '  "$schema": "https://docs.renovatebot.com/renovate-schema.json",\n' +
          '  "extends": ["some/renovate-config"]\n' +
          '}\n',
      );
      scm.getFileList.mockResolvedValue(['package.json']);
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, configFile): Promise<string | null> => {
          if (packageFile === 'package.json' && configFile === '.npmrc') {
            return Promise.resolve('.npmrc');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockResolvedValue('{}');
      await checkOnboardingBranch(config);
      const expectConfig = {
        ...config,
        onboardingBranch: 'test',
        renovateJsonPresent: true,
        warnings: [],
      };
      delete expectConfig.env;
      delete expectConfig.extends;
      delete expectConfig.ignorePresets;
      delete expectConfig.overrideDescription;
      expect(
        configModule.getOnboardingConfigContents,
      ).toHaveBeenCalledExactlyOnceWith(expectConfig, getConfigFileNames()[0]);
      const file = scm.commitAndPush.mock.calls[0][0].files[0] as FileAddition;
      const contents = file.contents?.toString();
      expect(contents).toBeJsonString();
      // TODO #22198
      expect(JSON.parse(contents!)).toEqual({
        $schema: 'https://docs.renovatebot.com/renovate-schema.json',
        extends: ['some/renovate-config'],
      });
    });

    it('handles skipped onboarding combined with requireConfig = optional', async () => {
      config.requireConfig = 'optional';
      GlobalConfig.set({
        onboarding: false,
        onboardingBranch: config.onboardingBranch,
        requireConfig: 'optional',
      });
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('handles skipped onboarding, requireConfig=required, and a config file', async () => {
      config.requireConfig = 'required';
      GlobalConfig.set({
        onboarding: false,
        onboardingBranch: config.onboardingBranch,
      });
      scm.getFileList.mockResolvedValueOnce(['renovate.json']);
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('handles skipped onboarding, requireConfig=ignored', async () => {
      config.requireConfig = 'ignored';
      GlobalConfig.set({
        onboarding: false,
        onboardingBranch: config.onboardingBranch,
        requireConfig: 'ignored',
      });
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('handles skipped onboarding, requireConfig=required, and no config file', async () => {
      config.requireConfig = 'required';
      GlobalConfig.set({
        onboarding: false,
        onboardingBranch: config.onboardingBranch,
        requireConfig: 'required',
      });
      scm.getFileList.mockResolvedValueOnce(['package.json']);
      fs.readLocalFile.mockResolvedValueOnce('{}');
      const onboardingResult = checkOnboardingBranch(config);
      await expect(onboardingResult).rejects.toThrow('disabled');
    });

    it('detects repo is onboarded via file', async () => {
      scm.getFileList.mockResolvedValueOnce(['renovate.json']);
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
      expect(onboardingCache.deleteOnboardingCache).toHaveBeenCalledTimes(1); // removes onboarding cache when repo is onboarded
    });

    it('handles removed cached file name', async () => {
      cache.getCache.mockReturnValue({ configFileName: '.renovaterc' });
      scm.getFileList.mockResolvedValueOnce(['renovate.json']);
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('handles cached file name', async () => {
      cache.getCache.mockReturnValue({ configFileName: '.renovaterc' });
      platform.getJsonFile.mockResolvedValueOnce({});
      const res = await checkOnboardingBranch(config);

      expect(logger.debug).toHaveBeenCalledWith(
        'Checking cached config file name',
      );

      expect(logger.debug).toHaveBeenCalledWith(
        'Existing config file confirmed',
      );

      expect(logger.debug).toHaveBeenCalledWith(
        {
          fileName: '.renovaterc',
          config: {},
        },
        'Repository config',
      );
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('handles cached package.json', async () => {
      cache.getCache.mockReturnValue({ configFileName: 'package.json' });
      platform.getJsonFile.mockResolvedValueOnce({ renovate: {} });
      fs.readLocalFile.mockResolvedValueOnce('{}');
      const res = await checkOnboardingBranch(config);

      expect(logger.debug).toHaveBeenCalledWith(
        'Checking cached config file name',
      );

      expect(logger.debug).toHaveBeenCalledWith(
        'Existing config file confirmed',
      );

      expect(logger.debug).toHaveBeenCalledWith(
        {
          fileName: 'package.json',
          config: {
            renovate: {},
          },
        },
        'Repository config',
      );
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('detects repo is onboarded via package.json config', async () => {
      scm.getFileList.mockResolvedValueOnce(['package.json']);
      fs.readLocalFile.mockResolvedValueOnce('{"renovate":{}}');
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('detects repo is onboarded via PR', async () => {
      config.requireConfig = 'optional';
      GlobalConfig.set({
        onboardingBranch: config.onboardingBranch,
        requireConfig: 'optional',
      });
      platform.findPr.mockResolvedValueOnce(mock<Pr>());
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeTrue();
    });

    it('throws if no required config', async () => {
      config.requireConfig = 'required';
      platform.findPr.mockResolvedValue(mock<Pr>());
      platform.getPrList.mockResolvedValueOnce([
        {
          ...mock<Pr>(),
          sourceBranch: 'renovate/something',
          state: 'open',
        },
      ]);
      await expect(checkOnboardingBranch(config)).rejects.toThrow(
        'disabled-closed-onboarding',
      );
    });

    it('rebases onboarding branch', async () => {
      const dummyCache = {
        scan: {
          master: {
            sha: 'base_sha',
            configHash: 'hash',
            packageFiles: {},
            extractionFingerprints: {},
          },
        },
      } satisfies RepoCacheData;
      cache.getCache.mockReturnValue(dummyCache);
      scm.getFileList.mockResolvedValue(['package.json']);
      platform.findPr.mockResolvedValue(null);
      platform.getBranchPr.mockResolvedValueOnce(mock<Pr>());
      rebase.rebaseOnboardingBranch.mockResolvedValueOnce(newOnboardingSha);
      const res = await checkOnboardingBranch(config);
      expect(res.repoIsOnboarded).toBeFalse();
      expect(res.branchList).toEqual(['renovate/configure']);
      expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
        'renovate/configure',
      );
      expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      expect(logger.debug).not.toHaveBeenCalledExactlyOnceWith(
        'Skip processing since the onboarding branch is up to date and default branch has not changed',
      ); // onboarding cache no longer valid

      expect(logger.info).toHaveBeenCalledWith(
        {
          branch: config.onboardingBranch,
          commit: newOnboardingSha,
          onboarding: true,
        },
        'Branch updated',
      );
    });

    it('skips processing onboarding branch when main/onboarding SHAs have not changed', async () => {
      GlobalConfig.set({
        platform: 'github',
        onboarding: true,
        onboardingBranch: config.onboardingBranch,
      });
      const dummyCache = {
        onboardingBranchCache: {
          defaultBranchSha: defaultSha,
          onboardingBranchSha: onboardingSha,
          isConflicted: false,
          isModified: false,
          configFileParsed: 'raw',
          configFileName: 'renovate.json',
        },
      } satisfies RepoCacheData;
      cache.getCache.mockReturnValue(dummyCache);
      scm.getFileList.mockResolvedValue(['package.json']);
      platform.findPr.mockResolvedValue(null); // finds closed onboarding pr
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { rebaseRequested: false } }),
      ); // finds open onboarding pr
      git.getBranchCommit
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(onboardingSha);
      config.onboardingRebaseCheckbox = true;
      await checkOnboardingBranch(config);
      expect(scm.commitAndPush).not.toHaveBeenCalled();
      expect(scm.mergeToLocal).not.toHaveBeenCalled();
    });

    it('skips processing onboarding branch on forgejo when main/onboarding SHAs have not changed', async () => {
      GlobalConfig.set({
        platform: 'forgejo',
        onboarding: true,
        onboardingBranch: config.onboardingBranch,
      });
      const dummyCache = {
        onboardingBranchCache: {
          defaultBranchSha: defaultSha,
          onboardingBranchSha: onboardingSha,
          isConflicted: false,
          isModified: false,
          configFileParsed: 'raw',
          configFileName: 'renovate.json',
        },
      } satisfies RepoCacheData;
      cache.getCache.mockReturnValue(dummyCache);
      scm.getFileList.mockResolvedValue(['package.json']);
      platform.findPr.mockResolvedValue(null); // finds closed onboarding pr
      platform.getBranchPr.mockResolvedValueOnce(
        mock<Pr>({ bodyStruct: { rebaseRequested: false } }),
      ); // finds open onboarding pr
      git.getBranchCommit
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(onboardingSha);
      config.onboardingRebaseCheckbox = true;
      await checkOnboardingBranch(config);
      expect(scm.commitAndPush).not.toHaveBeenCalled();
      expect(scm.mergeToLocal).not.toHaveBeenCalled();
    });

    it('processes modified onboarding branch and invalidates extract cache', async () => {
      const dummyCache = {
        scan: {
          master: {
            sha: defaultSha,
            configHash: 'hash',
            packageFiles: {},
            extractionFingerprints: {},
          },
        },
      } satisfies RepoCacheData;
      cache.getCache.mockReturnValue(dummyCache);
      platform.findPr.mockResolvedValue(null);
      platform.getBranchPr.mockResolvedValueOnce(mock<Pr>());
      git.getBranchCommit
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(newOnboardingSha);
      config.baseBranch = 'master';
      onboardingCache.isOnboardingBranchModified.mockResolvedValueOnce(true);
      onboardingCache.hasOnboardingBranchChanged.mockReturnValueOnce(true);
      onboardingCache.isOnboardingBranchConflicted.mockResolvedValueOnce(false);
      await checkOnboardingBranch(config);
      expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
        'renovate/configure',
      );
      expect(
        onboardingCache.setOnboardingCache,
      ).toHaveBeenCalledExactlyOnceWith(
        defaultSha,
        newOnboardingSha,
        false,
        true,
      );
      expect(dummyCache).toMatchObject({
        scan: {},
      });
    });

    it('skips processing conflicted onboarding branch', async () => {
      scm.getFileList.mockResolvedValue(['package.json']);
      platform.findPr.mockResolvedValue(null);
      platform.getBranchPr.mockResolvedValueOnce(mock<Pr>());
      platform.getBranchPr.mockResolvedValueOnce(mock<Pr>());
      git.getBranchCommit
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(onboardingSha);
      onboardingCache.isOnboardingBranchModified.mockResolvedValueOnce(true);
      onboardingCache.hasOnboardingBranchChanged.mockReturnValueOnce(true);
      onboardingCache.isOnboardingBranchConflicted.mockResolvedValueOnce(true);
      await checkOnboardingBranch(config);
      expect(scm.mergeToLocal).not.toHaveBeenCalled();
      expect(
        onboardingCache.setOnboardingCache,
      ).toHaveBeenCalledExactlyOnceWith(defaultSha, onboardingSha, true, true);
    });

    it('sets onboarding cache for existing onboarding branch', async () => {
      scm.getFileList.mockResolvedValue(['package.json']);
      platform.findPr.mockResolvedValue(null);
      platform.getBranchPr.mockResolvedValueOnce(mock<Pr>());
      git.getBranchCommit
        .mockReturnValueOnce(defaultSha)
        .mockReturnValueOnce(onboardingSha);
      onboardingCache.isOnboardingBranchModified.mockResolvedValueOnce(false);
      await checkOnboardingBranch(config);
      expect(scm.mergeToLocal).toHaveBeenCalled();
      expect(
        onboardingCache.setOnboardingCache,
      ).toHaveBeenCalledExactlyOnceWith(
        defaultSha,
        onboardingSha,
        false,
        false,
      );
    });

    describe('tests onboarding rebase/retry checkbox handling', () => {
      beforeEach(() => {
        GlobalConfig.set({
          platform: 'github',
          onboarding: true,
          onboardingBranch: config.onboardingBranch,
        });
        config.onboardingRebaseCheckbox = true;
        OnboardingState.prUpdateRequested = false;
        scm.getFileList.mockResolvedValueOnce(['package.json']);
        onboardingCache.isOnboardingBranchModified.mockResolvedValueOnce(true);
        platform.findPr.mockResolvedValueOnce(null);
      });

      it('detects unsupported platfom', async () => {
        const pl = 'bitbucket';
        GlobalConfig.set({
          platform: pl,
          onboarding: true,
          onboardingBranch: config.onboardingBranch,
        });
        platform.getBranchPr.mockResolvedValueOnce(mock<Pr>({}));

        await checkOnboardingBranch(config);

        expect(logger.trace).toHaveBeenCalledWith(
          `Platform '${pl}' does not support extended markdown`,
        );
        expect(OnboardingState.prUpdateRequested).toBeTrue();
        expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
          config.onboardingBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      });

      it('detects missing rebase checkbox', async () => {
        const pr = { bodyStruct: undefined };
        platform.getBranchPr.mockResolvedValueOnce(mock<Pr>(pr));

        await checkOnboardingBranch(config);

        expect(logger.debug).toHaveBeenCalledWith(
          `No rebase checkbox was found in the onboarding PR`,
        );
        expect(OnboardingState.prUpdateRequested).toBeTrue();
        expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
          config.onboardingBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      });

      it('detects manual pr update requested', async () => {
        const pr = { bodyStruct: { rebaseRequested: true } };
        platform.getBranchPr.mockResolvedValueOnce(mock<Pr>(pr));

        await checkOnboardingBranch(config);

        expect(logger.debug).toHaveBeenCalledWith(
          `Manual onboarding PR update requested`,
        );
        expect(OnboardingState.prUpdateRequested).toBeTrue();
        expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
          config.onboardingBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      });

      it('handles unchecked rebase checkbox', async () => {
        const pr = { bodyStruct: { rebaseRequested: false } };
        platform.getBranchPr.mockResolvedValueOnce(mock<Pr>(pr));

        await checkOnboardingBranch(config);

        expect(OnboardingState.prUpdateRequested).toBeFalse();
        expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
          config.onboardingBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      });

      it('treats forgejo as supporting extended markdown', async () => {
        GlobalConfig.set({
          platform: 'forgejo',
          onboarding: true,
          onboardingBranch: config.onboardingBranch,
        });
        const pr = { bodyStruct: { rebaseRequested: false } };
        platform.getBranchPr.mockResolvedValueOnce(mock<Pr>(pr));

        await checkOnboardingBranch(config);

        expect(logger.trace).not.toHaveBeenCalledWith(
          `Platform 'forgejo' does not support extended markdown`,
        );
        expect(OnboardingState.prUpdateRequested).toBeFalse();
        expect(scm.mergeToLocal).toHaveBeenCalledExactlyOnceWith(
          config.onboardingBranch,
        );
        expect(scm.commitAndPush).toHaveBeenCalledTimes(0);
      });
    });
  });
});
