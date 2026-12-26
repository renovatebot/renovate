import { DateTime } from 'luxon';
import { GlobalConfig } from '../../../../config/global.ts';
import {
  MANAGER_LOCKFILE_ERROR,
  PLATFORM_RATE_LIMIT_EXCEEDED,
  REPOSITORY_CHANGED,
} from '../../../../constants/error-messages.ts';
import { logger, removeMeta } from '../../../../logger/index.ts';
import { updateActionsLockfile } from '../../../../modules/manager/github-actions/artifacts.ts';
import { getAdditionalFiles } from '../../../../modules/manager/npm/post-update/index.ts';
import type { ArtifactError } from '../../../../modules/manager/types.ts';
import {
  ensureComment,
  ensureCommentRemoval,
} from '../../../../modules/platform/comment.ts';
import type { Pr } from '../../../../modules/platform/index.ts';
import { platform } from '../../../../modules/platform/index.ts';
import { scm } from '../../../../modules/platform/scm.ts';
import { ExternalHostError } from '../../../../types/errors/external-host-error.ts';
import { coerceArray } from '../../../../util/array.ts';
import { emojify } from '../../../../util/emoji.ts';
import { fingerprint } from '../../../../util/fingerprint.ts';
import * as template from '../../../../util/template/index.ts';
import { getCount, isLimitReached } from '../../../global/limits.ts';
import type { BranchConfig } from '../../../types.ts';
import { embedChangelogs } from '../../changelog/index.ts';
import {
  compileCommitBody,
  compileCommitTrailers,
} from '../../model/commit-body.ts';
import { refreshBranchConfig } from '../../updates/generate.ts';
import { checkAutoMerge } from '../pr/automerge.ts';
import { ensurePr, getPlatformPrOptions } from '../pr/index.ts';
import { setArtifactErrorStatus } from './artifacts.ts';
import { tryBranchAutomerge } from './automerge.ts';
import { bumpVersions } from './bump-versions.ts';
import {
  findClosedPrForModifiedBranch,
  prAlreadyExisted,
  rebaseCheck,
  userChangedTargetBranch,
} from './check-existing.ts';
import { commitFilesToBranch } from './commit.ts';
import { handleBranchError } from './errors.ts';
import executePostUpgradeCommands from './execute-post-upgrade-commands.ts';
import { getUpdatedPackageFiles } from './get-updated.ts';
import { handleClosedPr, handleModifiedPr } from './handle-existing.ts';
import { prBlockedByToResult } from './pr-blocked-by.ts';
import {
  decideBranchReuse,
  hasKeepUpdatedLabel,
  shouldReuseExistingBranch,
} from './reuse.ts';
import { isScheduledNow } from './schedule.ts';
import {
  computeInternalChecksStatus,
  setConfidence,
  setStability,
} from './status-checks.ts';
import type { ProcessBranchResult } from './types.ts';

const artifactErrorTopic = emojify(':warning: Artifact update problem');

async function reportArtifactErrors(
  config: BranchConfig,
  pr: Pr,
  artifactErrors: ArtifactError[],
): Promise<void> {
  logger.warn({ artifactErrors }, 'artifactErrors');
  let content = `Renovate failed to update `;
  content += artifactErrors.length > 1 ? 'artifacts' : 'an artifact';
  content += ' related to this branch. ';
  content += template.compile(config.userStrings!.artifactErrorWarning, config);
  if (config.upgrades.length) {
    content += emojify(
      `\n\n:recycle: Renovate will retry this branch, including artifacts, only when one of the following happens:\n\n`,
    );
    content +=
      ' - any of the package files in this branch needs updating, or \n';
    content += ' - the branch becomes conflicted, or\n';
    content += ' - you click the rebase/retry checkbox if found above, or\n';
    content +=
      ' - you rename this PR\'s title to start with "rebase!" to trigger it manually';
  } else {
    content += '\n\nRenovate will retry on the next eligible run.';
  }
  content += '\n\nThe artifact failure details are included below:\n\n';
  // TODO: types (#22198)
  for (const error of artifactErrors) {
    content += `##### File name: ${error.fileName!}\n\n`;
    content += `\`\`\`\n${error.stderr!}\n\`\`\`\n\n`;
  }
  content = platform.massageMarkdown(content, config.rebaseLabel);
  // v8 ignore else -- TODO: add test #40625
  if (!(
    config.suppressNotifications!.includes('artifactErrors') ||
    config.suppressNotifications!.includes('lockFileErrors')
  )) {
    if (GlobalConfig.get('dryRun')) {
      logger.info(
        `DRY-RUN: Would ensure lock file error comment in PR #${pr.number}`,
      );
    } else {
      await ensureComment({
        number: pr.number,
        topic: artifactErrorTopic,
        content,
      });
    }
  }
}

async function shouldWaitForChecks(
  config: BranchConfig,
  branchExists: boolean,
  dashboardRequested: boolean,
): Promise<boolean> {
  const status = await computeInternalChecksStatus(config);
  if (!status) {
    return false;
  }
  config.stabilityStatus = status.stabilityStatus;
  config.confidenceStatus = status.confidenceStatus;
  return (
    !dashboardRequested &&
    !branchExists &&
    config.stabilityStatus === 'yellow' &&
    ['not-pending', 'status-success'].includes(config.prCreation!)
  );
}

async function setBranchStatusChecks(config: BranchConfig): Promise<void> {
  await setStability(config);
  await setConfidence(config);
}

async function deleteBranchSilently(branchName: string): Promise<void> {
  try {
    await scm.deleteBranch(branchName);
  } catch (err) {
    /* v8 ignore next -- needs test */
    logger.debug({ branchName, err }, 'Branch auto-remove failed');
  }
}

export async function processBranch(
  branchConfig: BranchConfig,
  forceRebase = false,
): Promise<ProcessBranchResult> {
  let commitSha: string | null = null;
  let config: BranchConfig = { ...branchConfig };
  logger.trace({ config }, 'processBranch()');
  let branchExists = await scm.branchExists(config.branchName);
  const dependencyDashboardCheck =
    config.dependencyDashboardChecks?.[config.branchName];
  // Only allow a branch to be recreated with updates that are `pending` if we've explicitly constented with an `unpend` on the Dependency Dashboard, or when using `checkedBranches`
  const unpendRequested =
    dependencyDashboardCheck === 'unpend' ||
    dependencyDashboardCheck === 'global-config';
  let updatesVerified = false;
  if (!branchExists && config.branchPrefix !== config.branchPrefixOld) {
    const branchName = config.branchName.replace(
      config.branchPrefix!,
      config.branchPrefixOld!,
    );
    branchExists = await scm.branchExists(branchName);
    // v8 ignore else -- TODO: add test #40625
    if (branchExists) {
      config.branchName = branchName;
      logger.debug('Found existing branch with branchPrefixOld');
    }
  }

  if (
    !branchExists &&
    branchConfig.minimumGroupSize &&
    branchConfig.minimumGroupSize > branchConfig.upgrades.length &&
    !dependencyDashboardCheck
  ) {
    logger.debug(
      `Skipping branch creation as minimumGroupSize: ${branchConfig.minimumGroupSize} is not met`,
    );
    return {
      branchExists: false,
      result: 'minimum-group-size-not-met',
    };
  }

  let branchPr = await platform.getBranchPr(
    config.branchName,
    config.baseBranch,
  );
  logger.debug(`branchExists=${branchExists}`);
  logger.debug(`dependencyDashboardCheck=${dependencyDashboardCheck!}`);
  if (branchPr) {
    config.rebaseRequested = await rebaseCheck(config, branchPr);
    logger.debug(`PR rebase requested=${config.rebaseRequested}`);
  }
  const pendingRebaseTopic = emojify(':warning: Rebase not applied');
  const artifactNoticeTopic = emojify(
    ':information_source: Artifact update notice',
  );
  try {
    // Check if branch already existed
    let existingPr: Pr | null | undefined;
    if (!branchPr || config.automerge) {
      existingPr = await prAlreadyExisted(config);
    }
    if (existingPr?.state === 'merged') {
      logger.debug(`Matching PR #${existingPr.number} was merged previously`);
      if (config.automerge) {
        logger.debug('Disabling automerge because PR was merged previously');
        config.automerge = false;
        config.automergedPreviously = true;
      }
    } else if (!branchPr && existingPr && !dependencyDashboardCheck) {
      logger.debug(
        { prTitle: config.prTitle },
        `Closed PR #${existingPr.number} already exists. Skipping branch.`,
      );
      await handleClosedPr(config, existingPr);
      return {
        branchExists: false,
        prNo: existingPr.number,
        result: 'already-existed',
      };
    }
    if (!branchExists && branchConfig.pendingChecks && !unpendRequested) {
      logger.debug(
        `Branch ${config.branchName} creation is disabled because internalChecksFilter was not met`,
      );
      return {
        branchExists: false,
        result: 'pending',
      };
    }
    if (!branchExists) {
      if (config.mode === 'silent' && !dependencyDashboardCheck) {
        logger.debug(
          `Branch ${config.branchName} creation is disabled because mode=silent`,
        );
        return {
          branchExists,
          result: 'needs-approval',
        };
      }
      if (config.dependencyDashboardApproval && !dependencyDashboardCheck) {
        logger.debug(
          `Branch ${config.branchName} creation is disabled because dependencyDashboardApproval=true`,
        );
        return {
          branchExists,
          result: 'needs-approval',
        };
      }
    }

    logger.debug(
      `Open PR Count: ${getCount('ConcurrentPRs')}, Existing Branch Count: ${getCount('Branches')}, Hourly PR Count: ${getCount('HourlyPRs')}, Hourly Commit Count: ${getCount('HourlyCommits')}`,
    );

    // for a vulnerability alert this checks the VulnerabilityBranches count
    if (
      !branchExists &&
      isLimitReached('Branches', branchConfig) &&
      !dependencyDashboardCheck
    ) {
      logger.debug('Reached branch limit - skipping branch creation');
      return {
        branchExists,
        result: 'branch-limit-reached',
      };
    }
    if (
      !config.rebaseRequested &&
      isLimitReached('Commits') &&
      !dependencyDashboardCheck &&
      !config.isVulnerabilityAlert
    ) {
      logger.debug('Reached commits per run limit - skipping branch');
      return {
        branchExists,
        prNo: branchPr?.number,
        result: 'commit-per-run-limit-reached',
      };
    }
    if (
      !config.rebaseRequested &&
      isLimitReached('HourlyCommits', branchConfig) &&
      !dependencyDashboardCheck &&
      !config.isVulnerabilityAlert
    ) {
      logger.debug('Reached hourly commits limit - skipping branch');
      return {
        branchExists,
        prNo: branchPr?.number,
        result: 'commit-hourly-limit-reached',
      };
    }
    if (branchExists) {
      // check if branch is labeled to stop
      config.stopUpdating = branchPr?.labels?.includes(
        config.stopUpdatingLabel!,
      );

      const prRebaseChecked = !!branchPr?.bodyStruct?.rebaseRequested;

      if (
        !dependencyDashboardCheck &&
        !prRebaseChecked &&
        config.stopUpdating
      ) {
        logger.info(
          'Branch updating is skipped because stopUpdatingLabel is present in config',
        );
        return {
          branchExists: true,
          prNo: branchPr?.number,
          result: 'no-work',
        };
      }

      // A rebase or retry request is not consent to add an upgrade which has not met its internal checks, so only an unpend of this branch may override this
      if (!unpendRequested && config.pendingChecks) {
        if (config.rebaseRequested) {
          logger.info(
            'Branch updating is skipped because internalChecksFilter was not met, despite the requested rebase',
          );
          if (branchPr) {
            const content =
              'This branch has not been rebased, as its update has not yet met the internal checks configured for it, such as `minimumReleaseAge`. Rebasing it now would add a dependency version which is still within its configured observation period.\n\nRenovate will rebase this branch once its update has met those checks.';
            if (GlobalConfig.get('dryRun')) {
              logger.info(
                `DRY-RUN: Would ensure pending rebase comment in PR #${branchPr.number}`,
              );
            } else {
              await ensureComment({
                number: branchPr.number,
                topic: pendingRebaseTopic,
                content,
              });
            }
          }
        } else {
          logger.info(
            'Branch updating is skipped because internalChecksFilter was not met',
          );
        }
        return {
          branchExists: true,
          prNo: branchPr?.number,
          result: 'pending',
        };
      }

      logger.debug('Checking if PR has been edited');
      const branchIsModified = await scm.isBranchModified(
        config.branchName,
        config.baseBranch,
      );
      if (branchPr) {
        logger.debug(`Found existing branch PR #${branchPr.number}`);
        if (branchPr.state !== 'open') {
          logger.debug(
            'PR has been closed or merged since this run started - aborting',
          );
          throw new Error(REPOSITORY_CHANGED);
        }
        if (branchIsModified || userChangedTargetBranch(branchPr)) {
          logger.debug(`PR has been edited, PrNo:${branchPr.number}`);
          await handleModifiedPr(config, branchPr);
          if (!(!!dependencyDashboardCheck || config.rebaseRequested)) {
            return {
              branchExists,
              prNo: branchPr.number,
              result: 'pr-edited',
            };
          }
        }
      } else if (branchIsModified && !dependencyDashboardCheck) {
        const closedPr = await findClosedPrForModifiedBranch(config);
        if (!closedPr) {
          return {
            branchExists,
            result: 'pr-edited',
          };
        }
      }
    }

    // Check schedule
    config.isScheduledNow = isScheduledNow(config, 'schedule');
    if (!config.isScheduledNow && !dependencyDashboardCheck) {
      if (!branchExists) {
        logger.debug('Skipping branch creation as not within schedule');
        return {
          branchExists,
          result: 'not-scheduled',
        };
      }
      if (config.updateNotScheduled === false && !config.rebaseRequested) {
        logger.debug('Skipping branch update as not within schedule');
        return {
          branchExists,
          prNo: branchPr?.number,
          result: 'update-not-scheduled',
        };
      }
      if (
        !branchPr &&
        !(config.automerge && config.automergeType === 'branch') // if branch is configured for automerge there's no need for a PR
      ) {
        logger.debug('Skipping PR creation out of schedule');
        return {
          branchExists,
          result: 'not-scheduled',
        };
      }
      logger.debug(
        'Branch + PR exists but is not scheduled -- will update if necessary',
      );
    }
    if (
      await shouldWaitForChecks(
        config,
        branchExists,
        !!dependencyDashboardCheck,
      )
    ) {
      logger.debug(
        'Skipping branch creation due to internal status checks not met',
      );
      return { branchExists, result: 'pending' };
    }

    const reuseDecision = decideBranchReuse({
      config,
      branchPr,
      branchExists,
      dependencyDashboardCheck,
      forceRebase,
    });
    const { userRebaseRequested } = reuseDecision;
    if (reuseDecision.action === 'skip-update') {
      return {
        branchExists,
        prNo: branchPr?.number,
        result: 'no-work',
      };
    }
    if (reuseDecision.action === 'no-reuse') {
      config.reuseExistingBranch = false;
    } else if (reuseDecision.action === 'check-reuse') {
      config = await shouldReuseExistingBranch(config, branchPr);
    }
    // Rebuild from the base to discover the manager's targets. Keep the
    // rebase decision separate so an unchanged result needs no push.
    const canReuse =
      config.reuseExistingBranch && config.cacheFingerprintMatch === 'matched';
    if (config.artifactTargetsChanged) {
      config.reuseExistingBranch = false;
    }
    // TODO: types (#22198)
    logger.debug(`Using reuseExistingBranch: ${config.reuseExistingBranch!}`);
    if (!canReuse || config.artifactTargetsChanged) {
      await scm.checkoutBranch(config.baseBranch);
      const previousTargets = new Map(
        config.upgrades.map((upgrade) => [{ ...upgrade }, upgrade]),
      );
      config.upgrades = [...previousTargets.keys()];
      const res = await getUpdatedPackageFiles(config);
      // The dashboard and branch cache read remediation results from lookup's
      // upgrades. Keep target changes on the copies so retries start clean.
      for (const [upgrade, original] of previousTargets) {
        if (upgrade.remediationNotPossible) {
          original.remediationNotPossible = true;
        }
      }
      if (res.artifactErrors && config.artifactErrors) {
        res.artifactErrors = config.artifactErrors.concat(res.artifactErrors);
      }
      config = { ...config, ...res };
      if (config.updatedPackageFiles?.length) {
        logger.debug(
          `Updated ${config.updatedPackageFiles.length} package files`,
        );
        if (config.reuseExistingBranch && !forceRebase) {
          logger.debug(
            'Existing branch needs updating. Restarting processBranch() with a clean branch',
          );
          return processBranch(branchConfig, true);
        }
      } else {
        logger.debug('No package files need updating');
      }
      const additionalFiles = await getAdditionalFiles(
        config,
        branchConfig.packageFiles!,
      );
      config.artifactErrors = coerceArray(config.artifactErrors).concat(
        additionalFiles.artifactErrors,
      );
      // Managers report newValue/newVersion by mutating config.upgrades items
      // in place. updatedDeps holds copies. Dropping a no-op here changes only
      // metadata: the manager must return consistent package files and artifacts
      // for the whole group. If none remain, we commit no files.
      config.upgrades = config.upgrades.filter((upgrade) => {
        const previous = previousTargets.get(upgrade)!;
        const targetChanged =
          previous.newValue !== upgrade.newValue ||
          previous.newVersion !== upgrade.newVersion;
        // lock file updates keep newValue at currentValue and change only the version
        const versionChanged =
          upgrade.currentVersion !== undefined &&
          upgrade.newVersion !== undefined &&
          upgrade.newVersion !== upgrade.currentVersion;
        // as in lookup, currentDigest may be a prefix of the same newDigest
        const sameDigest =
          upgrade.currentDigest === undefined
            ? false
            : upgrade.newDigest?.startsWith(upgrade.currentDigest);
        const digestChanged = !!upgrade.newDigest && !sameDigest;
        const renamed =
          upgrade.newName !== undefined &&
          upgrade.newName !== upgrade.packageName;
        return (
          !targetChanged ||
          upgrade.newValue !== upgrade.currentValue ||
          versionChanged ||
          digestChanged ||
          renamed ||
          upgrade.isReplacement === true
        );
      });
      if (!config.upgrades.length) {
        if (config.artifactErrors.length) {
          // A retry must rerun the manager even if lookup still matches.
          branchConfig.artifactTargetsChanged = true;
          delete branchConfig.artifactTargetFingerprint;
          if (branchPr) {
            await reportArtifactErrors(config, branchPr, config.artifactErrors);
          } else if (!GlobalConfig.get('dryRun')) {
            logger.warn(
              { errors: config.artifactErrors },
              'Branch not updated because artifact update failed',
            );
          }
          return { branchExists, prNo: branchPr?.number, result: 'error' };
        }
        logger.debug('No upgrades remain after updating artifacts');
        if (branchExists) {
          // a static import creates a cycle through finalize/prune.ts and process/index.ts
          const { cleanUpBranches } = await import('../../finalize/prune.ts');
          await cleanUpBranches(
            {
              ...config,
              baseBranchPatterns: [],
              baseBranches: [config.baseBranch],
            },
            [config.branchName],
          );
          branchExists = await scm.branchExists(config.branchName);
        }
        return {
          branchExists,
          // cleanup closes the PR when it deletes the branch
          prNo: branchExists ? branchPr?.number : undefined,
          result: 'no-work',
        };
      }
      const targetsChanged = refreshBranchConfig(config, previousTargets);
      if (targetsChanged) {
        if (
          !branchPr &&
          !dependencyDashboardCheck &&
          config.prTitle !== branchConfig.prTitle
        ) {
          const previousPr = await prAlreadyExisted(config);
          if (previousPr?.state === 'closed') {
            await handleClosedPr(config, previousPr);
            return {
              branchExists: false,
              prNo: previousPr.number,
              result: 'already-existed',
            };
          }
        }
        delete config.stabilityStatus;
        delete config.confidenceStatus;
        if (
          await shouldWaitForChecks(
            config,
            branchExists,
            !!dependencyDashboardCheck,
          )
        ) {
          return { branchExists, result: 'pending' };
        }
      }
      if (
        !branchExists &&
        config.minimumGroupSize &&
        config.minimumGroupSize > config.upgrades.length &&
        !dependencyDashboardCheck
      ) {
        logger.debug(
          `Skipping branch creation as minimumGroupSize: ${config.minimumGroupSize} is not met`,
        );
        return {
          branchExists: false,
          result: 'minimum-group-size-not-met',
        };
      }
      config.artifactNotices = coerceArray(config.artifactNotices).concat(
        coerceArray(additionalFiles.artifactNotices),
      );
      config.updatedArtifacts = coerceArray(config.updatedArtifacts).concat(
        additionalFiles.updatedArtifacts,
      );
      // `gh actions-lock` rewrites the whole lockfile from the workflows on disk, so like the lock files above it runs once here, after every updated package file has been written, rather than per package file.
      const actionsLockfile = await updateActionsLockfile(
        config,
        branchConfig.packageFiles,
      );
      config.artifactErrors = config.artifactErrors.concat(
        actionsLockfile.artifactErrors,
      );
      config.updatedArtifacts = config.updatedArtifacts.concat(
        actionsLockfile.updatedArtifacts,
      );
      if (config.updatedArtifacts?.length) {
        logger.debug(
          {
            updatedArtifacts: config.updatedArtifacts.map((f) =>
              f.type === 'deletion' ? `${f.path} (delete)` : f.path,
            ),
          },
          `Updated ${config.updatedArtifacts.length} lock files`,
        );
        if (config.reuseExistingBranch && !forceRebase) {
          logger.debug(
            'Existing branch needs updating. Restarting processBranch() with a clean branch',
          );
          return processBranch(branchConfig, true);
        }
      } else {
        logger.debug('No updated lock files in branch');
      }

      await embedChangelogs({
        upgrades: config.upgrades,
        stage: 'branch',
      });

      const postUpgradeCommandResults =
        await executePostUpgradeCommands(config);

      if (postUpgradeCommandResults !== null) {
        const { updatedArtifacts, artifactErrors } = postUpgradeCommandResults;
        config.updatedArtifacts = updatedArtifacts;
        config.artifactErrors = artifactErrors;
      }

      // modifies the file changes in place to allow having a version bump in a packageFile or artifact
      await bumpVersions(config);

      removeMeta(['dep']);

      if (config.artifactErrors?.length) {
        if (config.releaseTimestamp) {
          logger.debug(`Branch timestamp: ${config.releaseTimestamp}`);
          const releaseTimestamp = DateTime.fromISO(config.releaseTimestamp);
          if (releaseTimestamp.plus({ hours: 2 }) < DateTime.local()) {
            logger.debug(
              'PR is older than 2 hours, raise PR with lock file errors',
            );
          } else if (branchExists) {
            logger.debug(
              'PR is less than 2 hours old but branchExists so updating anyway',
            );
          } else {
            logger.debug(
              'PR is less than 2 hours old - raise error instead of PR',
            );
            throw new Error(MANAGER_LOCKFILE_ERROR);
          }
        } else {
          logger.debug('PR has no releaseTimestamp');
        }
      } else if (config.updatedArtifacts?.length && branchPr) {
        // If there are artifacts, no errors, and an existing PR then ensure any artifacts error comment is removed
        if (GlobalConfig.get('dryRun')) {
          logger.info(
            `DRY-RUN: Would ensure comment removal in PR #${branchPr.number}`,
          );
        } else {
          // Remove artifacts error comment only if this run has successfully updated artifacts
          await ensureCommentRemoval({
            type: 'by-topic',
            number: branchPr.number,
            topic: artifactErrorTopic,
          });

          // v8 ignore else -- TODO: add test #40625
          if (!config.artifactNotices?.length) {
            await ensureCommentRemoval({
              type: 'by-topic',
              number: branchPr.number,
              topic: artifactNoticeTopic,
            });
          }
        }
      }
      const forcedManually = userRebaseRequested || !branchExists;

      if (config.isConflicted === undefined) {
        config.isConflicted = false;
        if (branchExists) {
          config.isConflicted = await scm.isBranchConflicted(
            config.baseBranch,
            config.branchName,
          );
        }
      }
      // When lookup catches up, confirm the transition even for an identical tree.
      const restoringLookup =
        config.artifactTargetsChanged === true && !targetsChanged;
      config.forceCommit =
        forcedManually || config.isConflicted || restoringLookup;

      // compile commit message with body, which maybe needs changelogs
      config.commitMessage = compileCommitBody(config, config.commitMessage!, {
        ...config,
        // changelog is on first upgrade
        logJSON: config.upgrades[0].logJSON,
        releases: config.upgrades[0].releases,
      });
      // compiled after the body, as before, so the trailer context sees the full commit message
      config.commitTrailers = compileCommitTrailers(config, config);

      // The matching lookup fingerprint already identifies the input upgrades.
      // Include dropped upgrades because they can still affect the artifacts.
      const finalTargets = targetsChanged
        ? fingerprint(
            [...previousTargets.keys()].map((upgrade) => [
              upgrade.newValue,
              upgrade.newVersion,
              upgrade.newDigest,
              upgrade.newName,
            ]),
          )
        : undefined;
      const reuseTargets =
        canReuse &&
        targetsChanged &&
        config.artifactTargetFingerprint === finalTargets &&
        !config.artifactErrors.length;
      if (!reuseTargets) {
        // A push can succeed even if a later checkout or status update fails.
        // Record the veto before the remote branch can change.
        if (targetsChanged) {
          branchConfig.artifactTargetsChanged = true;
          delete branchConfig.artifactTargetFingerprint;
        }
        commitSha = await commitFilesToBranch(config);
        if (commitSha && !config.artifactErrors.length) {
          branchConfig.artifactTargetFingerprint = finalTargets;
        }
      }
      // Checkout to base branch to ensure that the next branch processing always starts with git being on the baseBranch
      // baseBranch is not checked out at the start of processBranch() due to pull/16246
      await scm.checkoutBranch(config.baseBranch);
      if (restoringLookup && !commitSha) {
        // A rejected push can also return null. The branch may still contain
        // the manager's target, so do not restore lookup's PR or automerge.
        return { branchExists, prNo: branchPr?.number, result: 'no-work' };
      }
      if (restoringLookup) {
        branchConfig.artifactTargetsChanged = false;
      }
      updatesVerified = true;

      // only update artifact status if branch was updated
      // also do before platform automerge reattempt
      if (commitSha) {
        await setArtifactErrorStatus(config);
      }

      // a requested rebase has now been applied, so any comment explaining why we'd skipped it no longer applies
      if (commitSha && branchPr && config.rebaseRequested) {
        if (GlobalConfig.get('dryRun')) {
          logger.info(
            `DRY-RUN: Would ensure pending rebase comment removal in PR #${branchPr.number}`,
          );
        } else {
          await ensureCommentRemoval({
            type: 'by-topic',
            number: branchPr.number,
            topic: pendingRebaseTopic,
          });
        }
      }
    }

    if (branchPr) {
      const platformPrOptions = getPlatformPrOptions(config);
      if (
        commitSha &&
        platformPrOptions.usePlatformAutomerge &&
        platform.reattemptPlatformAutomerge
      ) {
        if (GlobalConfig.get('dryRun')) {
          logger.info(
            `DRY-RUN: Would reattempt platform automerge for PR #${branchPr.number}`,
          );
        } else {
          await platform.reattemptPlatformAutomerge({
            number: branchPr.number,
            platformPrOptions,
            sha: commitSha,
          });
        }
      }
      // v8 ignore else -- TODO: add test #40625
      if (platform.refreshPr) {
        await platform.refreshPr(branchPr.number);
      }
    }
    if (!commitSha && !branchExists) {
      // Artifact errors are normally reported on the PR. With nothing to commit
      // there is no PR, e.g. when lock file maintenance fails, so warn instead.
      // Avoid the `artifactErrors` key so the Dependency Dashboard shows it.
      // Skip dry-run, where nothing is ever committed.
      if (config.artifactErrors?.length && !GlobalConfig.get('dryRun')) {
        logger.warn(
          { errors: config.artifactErrors },
          'Branch not created because artifact update failed',
        );
      }
      return {
        branchExists,
        result: 'no-work',
      };
    }
    if (commitSha) {
      const action = branchExists ? 'updated' : 'created';
      logger.info({ commitSha }, `Branch ${action}`);
    }
    await setBranchStatusChecks(config);
    // new commit means status check are pretty sure pending but maybe not reported yet
    // if PR has not been created + new commit + prCreation !== immediate skip
    // but do not break when there are artifact errors
    if (
      !branchPr &&
      !config.artifactErrors?.length &&
      !userRebaseRequested &&
      commitSha &&
      config.prCreation !== 'immediate'
    ) {
      logger.debug(`Branch status pending, current sha: ${commitSha}`);
      return {
        branchExists: true,
        updatesVerified,
        result: 'pending',
        commitSha,
      };
    }

    // Try to automerge branch and finish if successful, but only if branch already existed before this run
    // skip if we have a non-immediate pr and there is an existing PR,
    // we want to update the PR and skip the Auto merge since status checks aren't done yet
    const canAutomerge = !commitSha || config.ignoreTests;
    if (!config.artifactErrors?.length && canAutomerge) {
      const mergeStatus = await tryBranchAutomerge(config, branchPr);
      logger.debug(`mergeStatus=${mergeStatus}`);
      if (mergeStatus === 'automerged') {
        if (GlobalConfig.get('dryRun')) {
          logger.info(`DRY-RUN: Would delete branch${config.branchName}`);
        } else {
          await deleteBranchSilently(config.branchName);
        }
        logger.debug('Branch is automerged - returning');
        return { branchExists: false, result: 'automerged' };
      }
      if (mergeStatus === 'off schedule') {
        if (userRebaseRequested) {
          config.forcePr = true;
        } else {
          logger.debug(
            'Branch cannot automerge now because automergeSchedule is off schedule - skipping',
          );
          return {
            branchExists,
            result: 'not-scheduled',
            commitSha,
          };
        }
      }
      if (
        mergeStatus === 'stale' &&
        ['conflicted', 'never'].includes(config.rebaseWhen!) &&
        /* v8 ignore next -- needs test */
        !hasKeepUpdatedLabel(config, branchPr)
      ) {
        logger.warn(
          'Branch cannot automerge because it is behind base branch and rebaseWhen setting disallows rebasing - raising a PR instead',
        );
        config.forcePr = true;
        config.branchAutomergeFailureMessage = mergeStatus;
      }
      if (
        mergeStatus === 'automerge aborted - merge queue' ||
        mergeStatus === 'automerge aborted - PR exists' ||
        mergeStatus === 'branch status error' ||
        mergeStatus === 'failed'
      ) {
        logger.debug(
          `Branch automerge not possible, mergeStatus:${mergeStatus}`,
        );
        config.forcePr = true;
        config.branchAutomergeFailureMessage = mergeStatus;
      }
    }
  } catch (err) {
    return handleBranchError(err, {
      branchExists,
      prNo: branchPr?.number,
      commitSha,
      updatesVerified,
    });
  }
  try {
    logger.debug('Ensuring PR');
    logger.debug(
      `There are ${config.errors!.length} errors and ${
        config.warnings!.length
      } warnings`,
    );
    const ensurePrResult = await ensurePr(config);
    if (ensurePrResult.type === 'without-pr') {
      const { prBlockedBy } = ensurePrResult;
      return {
        branchExists,
        prBlockedBy,
        result: prBlockedByToResult(prBlockedBy, config.isVulnerabilityAlert),
        commitSha,
      };
    }
    // v8 ignore else -- TODO: add test #40625
    if (ensurePrResult.type === 'with-pr') {
      const { pr, isNewPr } = ensurePrResult;
      branchPr = pr;
      // Retry setting branch statuses after PR/MR creation so that
      // platforms using MR pipelines (e.g. GitLab) have a pipeline to
      // associate the status with. The earlier call may have been
      // skipped if no pipeline existed yet.
      await setBranchStatusChecks(config);

      // only update artifact status if branch was updated
      if (commitSha) {
        await setArtifactErrorStatus(config);
      }
      if (config.artifactErrors?.length) {
        await reportArtifactErrors(config, pr, config.artifactErrors);
      } else {
        if (config.artifactNotices?.length) {
          const contentLines: string[] = [];
          for (const notice of config.artifactNotices) {
            contentLines.push(`##### File name: ${notice.file}`);
            contentLines.push(notice.message);
          }
          const content = contentLines.join('\n\n');
          await ensureComment({
            number: pr.number,
            topic: artifactNoticeTopic,
            content,
          });
        }

        if (config.automerge) {
          logger.debug('PR is configured for automerge');
          // skip automerge if there is a new commit or a newly created PR since status checks aren't done yet
          const statusChecksPending = !!commitSha || isNewPr;
          if (config.ignoreTests === true || !statusChecksPending) {
            logger.debug('checking auto-merge');
            const prAutomergeResult = await checkAutoMerge(pr, config);
            if (prAutomergeResult?.automerged) {
              return {
                branchExists,
                result: 'automerged',
                commitSha,
              };
            }
          } else {
            logger.debug(
              'Skipping automerge until status checks are reported for the new commit or PR',
            );
          }
        } else {
          logger.debug('PR is not configured for automerge');
        }
      }
    }
  } catch (err) {
    /* v8 ignore if -- needs test */
    if (
      err instanceof ExternalHostError ||
      [PLATFORM_RATE_LIMIT_EXCEEDED, REPOSITORY_CHANGED].includes(err.message)
    ) {
      logger.debug('Passing PR error up');
      throw err;
    }
    // Otherwise don't throw here - we don't want to stop the other renovations
    logger.error({ err }, `Error ensuring PR`);
  }
  if (!branchExists) {
    return {
      branchExists: true,
      updatesVerified,
      prNo: branchPr?.number,
      result: 'pr-created',
      commitSha,
    };
  }
  return {
    branchExists,
    updatesVerified,
    prNo: branchPr?.number,
    result: 'done',
    commitSha,
  };
}
