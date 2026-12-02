import { GlobalConfig } from '../../../../config/global.ts';
import type { RenovateConfig } from '../../../../config/types.ts';
import { logger } from '../../../../logger/index.ts';
import type { Pr } from '../../../../modules/platform/index.ts';
import { platform } from '../../../../modules/platform/index.ts';
import { scm } from '../../../../modules/platform/scm.ts';
import { regEx } from '../../../../util/regex.ts';
import { isScheduledNow } from './schedule.ts';
import { resolveBranchStatus } from './status-checks.ts';

export type AutomergeResult =
  | 'automerged'
  | 'automerge aborted - merge queue'
  | 'automerge aborted - PR exists'
  | 'branch status error'
  | 'failed'
  | 'no automerge'
  | 'stale'
  | 'off schedule'
  | 'not ready';

/**
 * Git errors meaning the base branch moved while Renovate was merging into it.
 * The update is retried on a later run instead of falling back to a PR.
 */
const staleBranchMessages = [
  'refusing to merge unrelated histories',
  'Not possible to fast-forward',
  'Updates were rejected because the tip of your current branch is behind',
  // `git push` refused because the remote base branch got new commits after Renovate fetched it
  '(fetch first)',
  // the server refused the ref update because the base branch changed while the push was in flight
  '(incorrect old value provided)',
];

/**
 * Detail line the server prints when the base branch moved while the push was in flight.
 * Git before 2.51 reports this race as `(failed to update ref)`, which is too generic to match alone.
 */
const baseBranchMovedDuringPush = regEx(
  /cannot lock ref '[^']+': is at [0-9a-f]+ but expected [0-9a-f]+/,
);

export async function tryBranchAutomerge(
  config: RenovateConfig,
  branchPr: Pr | null,
): Promise<AutomergeResult> {
  logger.debug('Checking if we can automerge branch');
  if (!(config.automerge && config.automergeType === 'branch')) {
    return 'no automerge';
  }
  if (!isScheduledNow(config, 'automergeSchedule')) {
    return 'off schedule';
  }
  if (branchPr) {
    return 'automerge aborted - PR exists';
  }
  const branchStatus = await resolveBranchStatus(
    config.branchName!,
    !!config.internalChecksAsSuccess,
    config.ignoreTests,
  );
  if (branchStatus === 'green') {
    logger.debug(`Automerging branch`);
    try {
      if (GlobalConfig.get('dryRun')) {
        // TODO: types (#22198)
        logger.info(`DRY-RUN: Would automerge branch ${config.branchName!}`);
      } else {
        await scm.checkoutBranch(config.baseBranch!);
        await scm.mergeAndPush(config.branchName!);
      }
      logger.info({ branch: config.branchName }, 'Branch automerged');
      return 'automerged'; // Branch no longer exists
    } catch (err) {
      /* v8 ignore if -- TODO: needs test */
      if (err.message === 'not ready') {
        logger.debug('Branch is not ready for automerge');
        return 'not ready';
      }
      if (
        staleBranchMessages.some((message) => err.message.includes(message)) ||
        baseBranchMovedDuringPush.test(err.message)
      ) {
        logger.debug({ err }, 'Branch automerge error');
        logger.info('Branch is not up to date - cannot automerge');
        return 'stale';
      }
      // A merge queue (or merge train) rejects direct pushes unless Renovate
      // is allowed to bypass it, so the push is attempted first and a PR is
      // created only if it was refused. The rejection message is platform
      // specific, so the platform is asked instead of parsing it.
      if (await platform.isBranchMergeQueueEnabled?.(config.baseBranch!)) {
        logger.warn(
          { baseBranch: config.baseBranch, err },
          'automergeType=branch is not possible because the base branch only accepts changes through its merge queue - falling back to creating a PR. Set automergeType=pr instead, or allow Renovate to bypass the merge queue.',
        );
        return 'automerge aborted - merge queue';
      }
      /* v8 ignore if -- TODO: needs test */
      if (err.message.includes('Protected branch')) {
        if (err.message.includes('status check')) {
          logger.debug(
            { err },
            'Branch is not ready for automerge: required status checks are remaining',
          );
          return 'not ready';
        }
        if (err.stack?.includes('reviewers')) {
          logger.info(
            { err },
            'Branch automerge is not possible due to branch protection (required reviewers)',
          );
          return 'failed';
        }
        logger.info(
          { err },
          'Branch automerge is not possible due to branch protection',
        );
        return 'failed';
      }
      logger.warn({ err }, 'Unknown error when attempting branch automerge');
      return 'failed';
    }
  } else if (branchStatus === 'red') {
    return 'branch status error';
  } else {
    logger.debug(`Branch status is "${branchStatus}" - skipping automerge`);
  }
  return 'no automerge';
}
