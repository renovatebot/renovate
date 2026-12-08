import { isUndefined } from '@sindresorhus/is';
import { GlobalConfig } from '../../../../config/global.ts';
import type { DefaultedRenovateConfig } from '../../../../config/types.ts';
import { logger } from '../../../../logger/index.ts';
import type { FindPRConfig, Pr } from '../../../../modules/platform/index.ts';
import { platform } from '../../../../modules/platform/index.ts';
import { scm } from '../../../../modules/platform/scm.ts';
import { getMigrationBranchName } from '../common.ts';
import { ConfigMigrationCommitMessageFactory } from './commit-message.ts';
import { createConfigMigrationBranch } from './create.ts';
import type { MigratedData } from './migrated-data.ts';
import { rebaseMigrationBranch } from './rebase.ts';

export type CheckConfigMigrationBranchResult =
  | { result: 'no-migration-branch' }
  | {
      result: 'migration-branch-exists' | 'migration-branch-modified';
      migrationBranch: string;
    };

export async function checkConfigMigrationBranch(
  config: DefaultedRenovateConfig,
  migratedConfigData: MigratedData,
): Promise<CheckConfigMigrationBranchResult> {
  logger.debug('checkConfigMigrationBranch()');
  const configMigrationCheckboxState =
    config.dependencyDashboardChecks?.configMigrationCheckboxState;

  const isCheckboxNotChecked =
    isUndefined(configMigrationCheckboxState) ||
    configMigrationCheckboxState === 'no-checkbox' ||
    configMigrationCheckboxState === 'unchecked';
  if (!config.configMigration && isCheckboxNotChecked) {
    logger.debug(
      'Config migration needed but config migration is disabled and checkbox not checked or not present.',
    );
    return { result: 'no-migration-branch' };
  }

  const configMigrationBranch = getMigrationBranchName(config);

  const branchPr = await migrationPrExists(
    configMigrationBranch,
    config.baseBranch,
  ); // handles open/autoclosed PRs

  if (!branchPr) {
    const commitMessageFactory = new ConfigMigrationCommitMessageFactory(
      config,
      migratedConfigData.filename,
    );
    const prTitle = commitMessageFactory.getPrTitle();
    const closedPrConfig: FindPRConfig = {
      branchName: configMigrationBranch,
      prTitle,
      state: 'closed',
      targetBranch: config.baseBranch,
    };

    // handles closed PR
    const closedPr = await platform.findPr(closedPrConfig);

    // found closed migration PR
    if (closedPr) {
      logger.debug('Closed config migration PR found.');

      // if a closed pr exists and the checkbox for config migration is not checked
      // return no-migration-branch result so that the checkbox gets added again
      // we only want to create a config migration pr if the checkbox is checked
      if (configMigrationCheckboxState !== 'checked') {
        logger.debug(
          'Config migration is enabled and needed. But a closed pr exists and checkbox is not checked. Skipping migration branch creation.',
        );
        return { result: 'no-migration-branch' };
      }

      logger.debug(
        'Closed migration PR found and checkbox is checked. Try to delete this old branch and create a new one.',
      );
      await handlePr(config, closedPr);
    }
  }

  let result: CheckConfigMigrationBranchResult['result'];

  if (branchPr) {
    logger.debug('Config Migration PR already exists');

    if (await isMigrationBranchModified(config, configMigrationBranch)) {
      logger.debug(
        'Config Migration branch has been modified. Skipping branch rebase.',
      );
      result = 'migration-branch-modified';
    } else {
      await rebaseMigrationBranch(config, migratedConfigData);
      if (platform.refreshPr) {
        const configMigrationPr = await platform.getBranchPr(
          configMigrationBranch,
          config.baseBranch,
        );
        if (configMigrationPr) {
          await platform.refreshPr(configMigrationPr.number);
        }
      }
      result = 'migration-branch-exists';
    }
  } else {
    logger.debug('Config Migration PR does not exist');
    logger.debug('Need to create migration PR');
    await createConfigMigrationBranch(config, migratedConfigData);
    result = 'migration-branch-exists';
  }
  if (!GlobalConfig.get('dryRun')) {
    await scm.checkoutBranch(configMigrationBranch);
  }
  return {
    migrationBranch: configMigrationBranch,
    result,
  };
}

export async function migrationPrExists(
  branchName: string,
  targetBranch?: string,
): Promise<Pr | null> {
  return await platform.getBranchPr(branchName, targetBranch);
}

async function handlePr(
  config: DefaultedRenovateConfig,
  pr: Pr,
): Promise<void> {
  if (await scm.branchExists(pr.sourceBranch)) {
    if (GlobalConfig.get('dryRun')) {
      logger.info(`DRY-RUN: Would delete branch ${pr.sourceBranch}`);
    } else {
      await scm.deleteBranch(pr.sourceBranch);
    }
  }
}

async function isMigrationBranchModified(
  config: DefaultedRenovateConfig,
  configMigrationBranch: string,
): Promise<boolean> {
  const baseBranch = config.defaultBranch!;
  return await scm.isBranchModified(configMigrationBranch, baseBranch);
}
