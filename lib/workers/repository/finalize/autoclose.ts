import { GlobalConfig } from '../../../config/global.ts';
import { logger } from '../../../logger/index.ts';
import type { Pr } from '../../../modules/platform/index.ts';
import { platform } from '../../../modules/platform/index.ts';
import { scm } from '../../../modules/platform/scm.ts';

export async function refreshPrForPruning(
  branchName: string,
  pr: Pr | null,
): Promise<{ pr: Pr | null; skip: boolean }> {
  if (!pr || GlobalConfig.get('dryRun')) {
    return { pr, skip: false };
  }
  const freshPr = await platform.getPr(pr.number, true);
  if (!freshPr) {
    logger.debug(
      { branchName, prNo: pr.number },
      'Could not refresh PR - skipping branch pruning',
    );
    return { pr: null, skip: true };
  }
  if (freshPr.state === 'open') {
    return { pr: freshPr, skip: false };
  }
  logger.debug(
    { branchName, prNo: pr.number, prState: freshPr.state },
    'PR is no longer open - skipping PR update',
  );
  return { pr: null, skip: false };
}

export async function autocloseResolvedBranch(
  branchName: string,
  pr: Pr | null,
): Promise<void> {
  if (pr) {
    if (GlobalConfig.get('dryRun')) {
      logger.info(
        { prNo: pr.number, prTitle: pr.title },
        `DRY-RUN: Would autoclose PR`,
      );
      return;
    }
    logger.info(
      { branchName, prNo: pr.number, prTitle: pr.title },
      'Autoclosing PR',
    );
    let newPrTitle = pr.title;
    if (!pr.title.endsWith('- autoclosed')) {
      newPrTitle += ' - autoclosed';
    }
    await platform.updatePr({
      number: pr.number,
      prTitle: newPrTitle,
      state: 'closed',
    });
    await scm.deleteBranch(branchName);
    return;
  }
  if (GlobalConfig.get('dryRun')) {
    logger.info(`DRY-RUN: Would delete orphan branch ${branchName}`);
    return;
  }
  logger.info({ branch: branchName }, `Deleting orphan branch`);
  await scm.deleteBranch(branchName);
}

export async function autocloseUnmodifiedBranch(
  branchName: string,
  branchPr: Pr | null,
): Promise<boolean> {
  const { pr, skip } = await refreshPrForPruning(branchName, branchPr);
  if (skip) {
    return false;
  }
  await autocloseResolvedBranch(branchName, pr);
  return true;
}
