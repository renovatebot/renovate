import {
  REPOSITORY_CANNOT_FORK,
  REPOSITORY_FORKED,
  REPOSITORY_FORK_MISSING,
} from '../../constants/error-messages.ts';
import { logger } from '../../logger/index.ts';
import type {
  ForkModeParams,
  ForkRepo,
  PlatformForkMode,
  RepoParams,
  RepoResult,
} from './types.ts';

export function getForkName(parentRepo: string): string {
  return parentRepo.replace('/', '-_-');
}

/**
 * Loads the target repo, resolves its fork and runs git init on the fork.
 */
export async function initForkRepo(
  ops: PlatformForkMode,
  params: RepoParams & { forkToken: string },
): Promise<RepoResult> {
  const repo = await ops.loadRepo(params);
  const fork = await initForkMode(ops, {
    repository: params.repository,
    isFork: repo.isFork,
    parentOfTarget: repo.parentRepo,
    defaultBranch: repo.defaultBranch,
    defaultBranchSha: repo.defaultBranchSha,
    forkToken: params.forkToken,
    forkOrg: params.forkOrg,
    forkCreation: params.forkCreation,
  });
  return ops.initForkGit(params, repo, fork);
}

export async function initForkMode(
  ops: PlatformForkMode,
  params: ForkModeParams,
): Promise<ForkRepo> {
  const { repository, forkToken, forkOrg, forkCreation } = params;
  logger.debug('Renovate is in fork mode');
  if (params.isFork) {
    logger.debug(
      `Forked repos cannot be processed when running with a forkToken, so this repo will be skipped`,
    );
    logger.debug(
      `Parent repo for this forked repo is ${params.parentOfTarget}`,
    );
    throw new Error(REPOSITORY_FORKED);
  }

  const forkedRepo = await findFork(ops, forkToken, repository, forkOrg);
  if (forkedRepo) {
    if (forkedRepo.defaultBranch !== params.defaultBranch) {
      await ops.setForkDefaultBranch(
        forkToken,
        forkedRepo,
        params.defaultBranch,
        params.defaultBranchSha,
      );
    }
    return forkedRepo;
  }

  if (forkCreation) {
    logger.debug('Forked repo is not found - attempting to create it');
    return await ops.createFork(forkToken, repository, {
      forkOrg,
      name: getForkName(repository),
    });
  }

  logger.debug('Forked repo is not found and forkCreation is disabled');
  throw new Error(REPOSITORY_FORK_MISSING);
}

async function findFork(
  ops: PlatformForkMode,
  token: string,
  repository: string,
  forkOrg?: string,
): Promise<ForkRepo | null> {
  const forks = await ops.listForks(token, repository);
  if (forkOrg) {
    logger.debug(`Searching for forked repo in forkOrg (${forkOrg})`);
    const forkedRepo = forks.find((repo) => repo.owner === forkOrg);
    if (forkedRepo) {
      logger.debug(`Found repo in forkOrg: ${forkedRepo.fullName}`);
      return forkedRepo;
    }
    logger.debug(`No repo found in forkOrg`);
  }
  logger.debug(`Searching for forked repo in user account`);
  let username: string;
  try {
    username = await ops.getTokenOwner(token);
  } catch {
    throw new Error(REPOSITORY_CANNOT_FORK);
  }
  const forkedRepo = forks.find((repo) => repo.owner === username);
  if (forkedRepo) {
    logger.debug(`Found repo in user account: ${forkedRepo.fullName}`);
    return forkedRepo;
  }
  logger.debug(`No repo found in user account`);
  return null;
}
