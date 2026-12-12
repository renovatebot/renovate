import type { RenovateConfig } from '~test/util.ts';
import { fakeSha, git, logger, partial, platform, scm } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { type AllConfig } from '../../../config/types.ts';
import type { Pr } from '../../../modules/platform/index.ts';
import * as _cache from '../../../util/cache/repository/index.ts';
import type { BranchConfig } from '../../types.ts';
import * as _inherited from '../init/inherited.ts';
import * as _merge from '../init/merge.ts';
import * as _process from '../process/index.ts';
import * as _prComment from './comment.ts';
import { checkReconfigureBranch } from './index.ts';
import * as _utils from './utils.ts';
import * as _validate from './validate.ts';

vi.mock('./validate.ts');
vi.mock('./utils.ts');
vi.mock('../../../util/git/index.ts');
vi.mock('../process/index.ts');
vi.mock('./comment.ts');
vi.mock('../init/inherited.ts');
vi.mock('../init/merge.ts');
vi.mock('../../../util/cache/repository/index.ts');

const validate = vi.mocked(_validate);
const utils = vi.mocked(_utils);
const process = vi.mocked(_process);
const prComment = vi.mocked(_prComment);
const inherited = vi.mocked(_inherited);
const merge = vi.mocked(_merge);
const cache = vi.mocked(_cache);

describe('workers/repository/reconfigure/index', () => {
  const config = partial<RenovateConfig>({
    branchPrefix: 'prefix/',
    baseBranch: 'base',
    statusCheckNames: partial<RenovateConfig['statusCheckNames']>({
      configValidation: 'config-validation',
    }),
  });
  const repoConfig: AllConfig = {};
  const reconfigureBranchSha = fakeSha('sha1');

  beforeEach(() => {
    GlobalConfig.reset();
    scm.branchExists.mockResolvedValue(true);
    git.getBranchCommit.mockReturnValue(reconfigureBranchSha);
    validate.validateReconfigureBranch.mockResolvedValue(true);
    platform.findPr.mockResolvedValue(partial<Pr>({ number: 1 }));
    utils.getReconfigureConfig.mockResolvedValue({
      ok: true,
      configFileName: 'renovate.json',
      config: { labels: ['label'] },
    });
    utils.getReconfigureBranchName.mockReturnValue('prefix/reconfigure');
    process.extractDependencies.mockResolvedValue({
      branches: [partial<BranchConfig>()],
      branchList: ['some-branch'],
      packageFiles: {},
    });
    merge.mergeRenovateConfig.mockResolvedValue(config);
    inherited.mergeInheritedConfig.mockResolvedValue(config);
    cache.getCache.mockReturnValue({});
  });

  it('no effect when running with platform=local', async () => {
    GlobalConfig.set({ platform: 'local' });
    await checkReconfigureBranch(config, repoConfig);

    expect(logger.logger.debug).toHaveBeenCalledWith(
      'Not attempting to reconfigure when running with local platform',
    );
  });

  it('no effect on repo with no reconfigure branch', async () => {
    scm.branchExists.mockResolvedValueOnce(false);
    await checkReconfigureBranch(config, repoConfig);

    expect(logger.logger.debug).toHaveBeenCalledWith(
      { reconfigureBranch: 'prefix/reconfigure' },
      'No reconfigure branch found',
    );
  });

  it('skips if reconfigure branch unchanged', async () => {
    cache.getCache.mockReturnValue({
      reconfigureBranchCache: {
        reconfigureBranchSha,
        isConfigValid: true,
        extractionSucceeded: true,
        requireConfig: 'required',
      },
    });
    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();
    expect(
      validate.validateReconfigureBranch,
    ).not.toHaveBeenCalledExactlyOnceWith();
  });

  it('migrates the extract result persisted by earlier versions', async () => {
    const repoCache = {
      reconfigureBranchCache: {
        reconfigureBranchSha,
        isConfigValid: true,
        extractResult: { packageFiles: {} },
        requireConfig: 'required' as const,
      },
    };
    cache.getCache.mockReturnValue(repoCache);

    await checkReconfigureBranch(config, repoConfig);

    expect(repoCache.reconfigureBranchCache).toEqual({
      reconfigureBranchSha,
      isConfigValid: true,
      extractionSucceeded: true,
      requireConfig: 'required',
    });
    expect(validate.validateReconfigureBranch).not.toHaveBeenCalled();
  });

  describe('when requireConfig changes without a new commit', () => {
    beforeEach(() => {
      platform.findPr.mockResolvedValue(null);
    });

    it('re-checks a branch that passed with requireConfig=optional', async () => {
      cache.getCache.mockReturnValue({
        reconfigureBranchCache: {
          reconfigureBranchSha,
          isConfigValid: true,
          requireConfig: 'optional',
        },
      });
      GlobalConfig.set({ requireConfig: 'required' });
      utils.getReconfigureConfig.mockResolvedValue({
        ok: false,
        errMessage: 'Validation Failed - No config file found',
      });

      await checkReconfigureBranch(config, repoConfig);

      expect(utils.getReconfigureConfig).toHaveBeenCalledOnce();
      expect(utils.setBranchStatus).toHaveBeenCalledExactlyOnceWith(
        'prefix/reconfigure',
        'Validation Failed - No config file found',
        'red',
        'config-validation',
      );
    });

    it('re-checks a branch that failed with requireConfig=required', async () => {
      cache.getCache.mockReturnValue({
        reconfigureBranchCache: {
          reconfigureBranchSha,
          isConfigValid: false,
          requireConfig: 'required',
        },
      });
      GlobalConfig.set({ requireConfig: 'optional' });
      utils.getReconfigureConfig.mockResolvedValue({
        ok: true,
        configFileName: null,
        config: {},
      });

      await checkReconfigureBranch(config, repoConfig);

      expect(utils.getReconfigureConfig).toHaveBeenCalledOnce();
      expect(utils.setBranchStatus).toHaveBeenCalledExactlyOnceWith(
        'prefix/reconfigure',
        'Validation Successful',
        'green',
        'config-validation',
      );
    });

    it('re-checks a branch cached without requireConfig', async () => {
      cache.getCache.mockReturnValue({
        reconfigureBranchCache: {
          reconfigureBranchSha,
          isConfigValid: true,
        },
      });

      await checkReconfigureBranch(config, repoConfig);

      expect(utils.getReconfigureConfig).toHaveBeenCalledOnce();
    });
  });

  it('skips if error while finding reconfigure config', async () => {
    utils.getReconfigureConfig.mockResolvedValue({
      ok: false,
      configFileName: 'renovate.json',
      errMessage: 'error',
    });
    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();
    expect(
      validate.validateReconfigureBranch,
    ).not.toHaveBeenCalledExactlyOnceWith();
  });

  it('skips if reconfigure config is invalid', async () => {
    validate.validateReconfigureBranch.mockResolvedValue(false);
    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();

    expect(logger.logger.debug).toHaveBeenCalledWith(
      'Found errors in reconfigure config. Skipping dependencies extraction',
    );
  });

  it('validates reconfigure branch and skips extraction if no reconfigure pr', async () => {
    platform.findPr.mockResolvedValue(null);
    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();

    expect(logger.logger.debug).toHaveBeenCalledWith(
      'No reconfigure pr found. Skipping dependencies extraction',
    );
  });

  it('extracts deps and adds comment when branch and reconfigure pr both exist', async () => {
    cache.getCache.mockReturnValue({
      reconfigureBranchCache: {
        reconfigureBranchSha,
        isConfigValid: true,
      },
    });
    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();
    expect(prComment.ensureReconfigurePrComment).toHaveBeenCalled();
  });

  it('tells the pr comment that the config file is kept', async () => {
    await checkReconfigureBranch(config, repoConfig);

    expect(prComment.ensureReconfigurePrComment).toHaveBeenCalledWith(
      expect.anything(),
      {},
      [expect.anything()],
      'prefix/reconfigure',
      { number: 1 },
      false,
    );
  });

  describe('when the reconfigure branch has no config file', () => {
    beforeEach(() => {
      utils.getReconfigureConfig.mockResolvedValue({
        ok: true,
        configFileName: null,
        config: {},
      });
    });

    it('passes the status check without validating a config file', async () => {
      platform.findPr.mockResolvedValue(null);

      await checkReconfigureBranch(config, repoConfig);

      expect(validate.validateReconfigureBranch).not.toHaveBeenCalled();
      expect(utils.setBranchStatus).toHaveBeenCalledExactlyOnceWith(
        'prefix/reconfigure',
        'Validation Successful',
        'green',
        'config-validation',
      );
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'No reconfigure pr found. Skipping dependencies extraction',
      );
    });

    it('extracts deps and tells the pr comment that no config file is used', async () => {
      await checkReconfigureBranch(config, repoConfig);

      expect(validate.validateReconfigureBranch).not.toHaveBeenCalled();
      expect(process.extractDependencies).toHaveBeenCalled();
      expect(prComment.ensureReconfigurePrComment).toHaveBeenCalledWith(
        expect.anything(),
        {},
        [expect.anything()],
        'prefix/reconfigure',
        { number: 1 },
        true,
      );
      expect(utils.setBranchStatus).toHaveBeenLastCalledWith(
        'prefix/reconfigure',
        'Validation Successful',
        'green',
        'config-validation',
      );
    });
  });

  it('passes the default branch to the extraction config', async () => {
    await checkReconfigureBranch(
      { ...config, defaultBranch: 'main' },
      repoConfig,
    );
    expect(inherited.mergeInheritedConfig).toHaveBeenCalledWith(
      expect.objectContaining({ defaultBranch: 'main', baseBranch: 'main' }),
    );
  });

  it('keeps secrets and variables for resolving the reconfigure config', async () => {
    await checkReconfigureBranch(config, {
      secrets: { SECRET: 'secret-value' },
      variables: { VARIABLE: 'variable-value' },
    });

    expect(inherited.mergeInheritedConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        secrets: { SECRET: 'secret-value' },
        variables: { VARIABLE: 'variable-value' },
      }),
    );
  });

  it('applies secrets and variables after merging the reconfigure config', async () => {
    const secretsAndVariables: AllConfig = {
      secrets: { SECRET: 'secret-value' },
      variables: { VARIABLE: 'variable-value' },
    };
    const resolvedConfig = {
      ...config,
      ...secretsAndVariables,
      labels: ['{{ secrets.SECRET }}-{{ variables.VARIABLE }}'],
    };
    inherited.mergeInheritedConfig.mockResolvedValueOnce(resolvedConfig);
    merge.mergeRenovateConfig.mockResolvedValueOnce(resolvedConfig);

    await checkReconfigureBranch(config, secretsAndVariables);

    expect(process.extractDependencies).toHaveBeenCalledWith(
      expect.objectContaining({ labels: ['secret-value-variable-value'] }),
      false,
    );
  });

  it('skips pr comment and fails the status check if error during deps extraction', async () => {
    process.extractDependencies.mockRejectedValue(new Error());

    await expect(checkReconfigureBranch(config, repoConfig)).toResolve();

    expect(prComment.ensureReconfigurePrComment).not.toHaveBeenCalled();
    expect(logger.logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      'Error while extracting dependencies using the reconfigure config',
    );
    expect(utils.setBranchStatus).toHaveBeenCalledWith(
      'prefix/reconfigure',
      'Failed to extract dependencies using the new config',
      'red',
      'config-validation',
    );
  });
});
