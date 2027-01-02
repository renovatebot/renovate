import { GlobalConfig } from '../../../config/global.ts';
import { applySecretsAndVariablesToConfig } from '../../../config/secrets.ts';
import type { AllConfig, RenovateConfig } from '../../../config/types.ts';
import { logger } from '../../../logger/index.ts';
import { platform } from '../../../modules/platform/index.ts';
import { scm } from '../../../modules/platform/scm.ts';
import { getCache } from '../../../util/cache/repository/index.ts';
import { getInheritedOrGlobal } from '../../../util/common.ts';
import { getBranchCommit } from '../../../util/git/index.ts';
import { mergeInheritedConfig } from '../init/inherited.ts';
import { mergeRenovateConfig } from '../init/merge.ts';
import type { ExtractResult } from '../process/extract-update.ts';
import { extractDependencies } from '../process/index.ts';
import { ensureReconfigurePrComment } from './comment.ts';
import {
  deleteReconfigureBranchCache,
  setReconfigureBranchCache,
} from './reconfigure-cache.ts';
import {
  getReconfigureBranchName,
  getReconfigureConfig,
  setBranchStatus,
} from './utils.ts';
import { validateReconfigureBranch } from './validate.ts';

export async function checkReconfigureBranch(
  config: RenovateConfig,
  repoConfig: AllConfig,
): Promise<void> {
  logger.debug('checkReconfigureBranch()');
  if (GlobalConfig.get('platform') === 'local') {
    logger.debug(
      'Not attempting to reconfigure when running with local platform',
    );
    return;
  }

  const context = config.statusCheckNames?.configValidation;
  const reconfigureBranch = getReconfigureBranchName(config.branchPrefix!);
  const branchExists = await scm.branchExists(reconfigureBranch);

  // this is something the user initiates, skip if no branch exists
  if (!branchExists) {
    logger.debug({ reconfigureBranch }, 'No reconfigure branch found');
    deleteReconfigureBranchCache(); // in order to remove cache when the branch has been deleted
    return;
  }

  const existingPr = await platform.findPr({
    branchName: reconfigureBranch,
    state: 'open',
    includeOtherAuthors: true,
    targetBranch: config.defaultBranch,
  });
  const branchSha = getBranchCommit(reconfigureBranch)!;
  const cache = getCache();
  const reconfigureCache = cache.reconfigureBranchCache;
  // migrate the extract result persisted by earlier versions
  if (reconfigureCache?.extractResult) {
    reconfigureCache.extractionSucceeded = true;
    delete reconfigureCache.extractResult;
  }

  // only use valid cached information
  const isCacheUsable = !existingPr || reconfigureCache?.extractionSucceeded;
  // requireConfig decides whether a branch without config file is accepted
  if (
    reconfigureCache?.reconfigureBranchSha === branchSha &&
    reconfigureCache.requireConfig === getInheritedOrGlobal('requireConfig') &&
    isCacheUsable
  ) {
    logger.debug('Skipping validation check as branch sha is unchanged');
    return;
  }

  const result = await getReconfigureConfig(reconfigureBranch);

  if (!result.ok) {
    await setBranchStatus(reconfigureBranch, result.errMessage, 'red', context);
    setReconfigureBranchCache(branchSha, false);
    await scm.checkoutBranch(config.defaultBranch!);
    return;
  }

  // without a config file there is nothing to validate: the repository uses only the global and inherited config
  if (result.configFileName === null) {
    await setBranchStatus(
      reconfigureBranch,
      'Validation Successful',
      'green',
      context,
    );
  } else {
    const isValidConfig = await validateReconfigureBranch(
      config,
      result.config,
      result.configFileName,
      existingPr,
    );

    if (!isValidConfig) {
      logger.debug(
        'Found errors in reconfigure config. Skipping dependencies extraction',
      );
      await scm.checkoutBranch(config.defaultBranch!);
      return;
    }
  }

  if (!existingPr) {
    logger.debug('No reconfigure pr found. Skipping dependencies extraction');
    await scm.checkoutBranch(config.defaultBranch!);
    return;
  }

  let extractResult: ExtractResult;
  // Recompute config similar to repo config processing
  // Get non-global config from file config
  // Merge it with inherited and static repo config
  // Finally, merge the reconfigure config
  let newConfig = GlobalConfig.set(
    applySecretsAndVariablesToConfig({
      config: repoConfig,
      // keep them for the presets resolved by mergeRenovateConfig
      deleteSecrets: false,
      deleteVariables: false,
    }),
  );
  newConfig.defaultBranch = config.defaultBranch;
  newConfig.baseBranch = config.defaultBranch;
  newConfig.repoIsOnboarded = true;
  newConfig.errors = [];
  newConfig.warnings = [];

  try {
    newConfig = await mergeInheritedConfig(newConfig);
    newConfig = await mergeRenovateConfig(newConfig, reconfigureBranch);
    // Presets resolved by mergeRenovateConfig can contribute new templates, so
    // apply secrets and variables again like initRepo does after getRepoConfig
    newConfig = applySecretsAndVariablesToConfig({ config: newConfig });
    await scm.checkoutBranch(config.defaultBranch!);
    extractResult = await extractDependencies(newConfig, false);
  } catch (err) {
    logger.warn(
      { err },
      'Error while extracting dependencies using the reconfigure config',
    );
    await setBranchStatus(
      reconfigureBranch,
      'Failed to extract dependencies using the new config',
      'red',
      context,
    );
    setReconfigureBranchCache(branchSha, true);
    await scm.checkoutBranch(config.defaultBranch!); // being cautious
    return;
  }

  const commentEnsured = await ensureReconfigurePrComment(
    newConfig,
    extractResult.packageFiles,
    extractResult.branches,
    reconfigureBranch,
    existingPr,
    result.configFileName === null,
  );

  await setBranchStatus(
    reconfigureBranch,
    'Validation Successful',
    'green',
    context,
  );
  // if comment is not added or updated, re-process the reconfigure branch on next run and do not skip
  setReconfigureBranchCache(branchSha, true, commentEnsured);
  await scm.checkoutBranch(config.defaultBranch!); //being cautious
}
