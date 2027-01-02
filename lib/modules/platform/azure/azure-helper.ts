import type { WebApiTeam } from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type {
  GitCommit,
  GitItem,
  GitRef,
  GitTreeRef,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { GitPullRequestMergeStrategy } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import type {
  PolicyConfiguration,
  PolicyEvaluationRecord,
} from 'azure-devops-node-api/interfaces/PolicyInterfaces.js';
import { logger } from '../../../logger/index.ts';
import { isNotNullOrUndefined } from '../../../util/array.ts';
import { streamToString } from '../../../util/streams.ts';
import { getNewBranchName } from '../util.ts';
import * as azureApi from './azure-got-wrapper.ts';
import { WrappedException } from './schema.ts';
import type { AzureBranchObj } from './types.ts';
import {
  getBranchNameWithoutRefsPrefix,
  getBranchNameWithoutRefsheadsPrefix,
} from './util.ts';

const mergePolicyGuid = 'fa4e907d-c16b-4a4c-9dfa-4916e5d171ab'; // Magic GUID for merge strategy policy configurations

export async function getRefs(
  repoId: string,
  branchName?: string,
): Promise<GitRef[]> {
  logger.debug(`getRefs(${repoId}, ${branchName!})`);
  const azureApiGit = await azureApi.gitApi();
  const refs = await azureApiGit.getRefs(
    repoId,
    undefined,
    getBranchNameWithoutRefsPrefix(branchName),
  );
  return refs;
}

export async function getAzureBranchObj(
  repoId: string,
  branchName: string,
  from?: string,
): Promise<AzureBranchObj> {
  const fromBranchName = getNewBranchName(from);
  const refs = await getRefs(repoId, fromBranchName);
  if (refs.length === 0) {
    logger.debug(`getAzureBranchObj without a valid from, so initial commit.`);
    // TODO: fix undefined
    return {
      name: getNewBranchName(branchName)!,
      oldObjectId: '0000000000000000000000000000000000000000',
    };
  }
  return {
    // TODO: fix undefined (#22198)
    name: getNewBranchName(branchName)!,
    oldObjectId: refs[0].objectId!,
  };
}

// if no branchName, look globally
export async function getFile(
  repoId: string,
  filePath: string,
  branchName: string,
): Promise<string | null> {
  logger.trace(`getFile(filePath=${filePath}, branchName=${branchName})`);
  const azureApiGit = await azureApi.gitApi();
  const item = await azureApiGit.getItemText(
    repoId,
    filePath,
    undefined,
    undefined,
    0, // because we look for 1 file
    false,
    false,
    true,
    {
      versionType: 0, // branch
      versionOptions: 0,
      version: getBranchNameWithoutRefsheadsPrefix(branchName),
    },
  );

  if (item?.readable) {
    const fileContent = await streamToString(item);
    try {
      const result = WrappedException.safeParse(fileContent);
      if (result.success) {
        if (result.data.typeKey === 'GitItemNotFoundException') {
          logger.warn({ filePath }, 'Unable to find file');
          return null;
        }
        // v8 ignore else -- TODO: add test #40625
        if (result.data.typeKey === 'GitUnresolvableToCommitException') {
          logger.warn({ branchName }, 'Unable to find branch');
          return null;
        }
      }
    } catch /* v8 ignore next -- non-JSON error body falls through to raw file content, parse failure not simulated in specs */ {
      // it 's not a JSON, so I send the content directly with the line under
    }

    return fileContent;
  }

  return null; // no file found
}

export async function getCommitDetails(
  commit: string,
  repoId: string,
): Promise<GitCommit> {
  logger.debug(`getCommitDetails(${commit}, ${repoId})`);
  const azureApiGit = await azureApi.gitApi();
  const results = await azureApiGit.getCommit(commit, repoId);
  return results;
}

interface MergeStrategyPolicyConfiguration {
  allowNoFastForward?: boolean;
  allowSquash?: boolean;
  allowRebase?: boolean;
  allowRebaseMerge?: boolean;
}

const policyKeyByStrategy: Record<
  GitPullRequestMergeStrategy,
  keyof MergeStrategyPolicyConfiguration
> = {
  [GitPullRequestMergeStrategy.NoFastForward]: 'allowNoFastForward',
  [GitPullRequestMergeStrategy.Squash]: 'allowSquash',
  [GitPullRequestMergeStrategy.Rebase]: 'allowRebase',
  [GitPullRequestMergeStrategy.RebaseMerge]: 'allowRebaseMerge',
};

/**
 * How specific a policy scope is for this repository and branch, compared
 * element by element: a repository-level scope wins over a project-wide one
 * (`repositoryId: null`), then `Exact` wins over `Prefix` over
 * `DefaultBranch`, then a longer prefix wins over a shorter one.
 */
type Specificity = [
  repositoryMatch: number,
  matchKindRank: number,
  prefixLength: number,
];

const matchKindRank = { DefaultBranch: 0, Prefix: 1, Exact: 2 } as const;

function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Returns the first strategy, in the order of GitPullRequestMergeStrategy,
 * that every given policy allows.
 */
function findStrategyAllowedByAll(
  policies: MergeStrategyPolicyConfiguration[],
): GitPullRequestMergeStrategy | undefined {
  for (const [key, policyKey] of Object.entries(policyKeyByStrategy)) {
    if (policies.every((policy) => policy[policyKey] === true)) {
      return parseInt(key, 10) satisfies GitPullRequestMergeStrategy;
    }
  }
  return undefined;
}

export async function getMergeMethod(
  repoId: string,
  project: string,
  branchRef?: string | null,
  defaultBranch?: string,
): Promise<GitPullRequestMergeStrategy> {
  logger.debug(
    `getMergeMethod(branchRef=${branchRef}, defaultBranch=${defaultBranch})`,
  );
  interface Scope {
    repositoryId: string;
    refName?: string;
    matchKind: 'Prefix' | 'Exact' | 'DefaultBranch';
  }
  /** Returns `null` when the scope does not apply to this repository and branch. */
  function getScopeSpecificity(scope: Scope): Specificity | null {
    const repositoryMatch = scope.repositoryId === repoId ? 1 : 0;
    // TODO: types (#22198)
    const isDefaultBranchRef =
      !branchRef || branchRef === `refs/heads/${defaultBranch!}`;
    const isOtherRepository =
      !!scope.repositoryId && scope.repositoryId !== repoId;
    if (
      scope.matchKind === 'DefaultBranch' &&
      isDefaultBranchRef &&
      !isOtherRepository
    ) {
      return [repositoryMatch, matchKindRank.DefaultBranch, 0];
    }
    if (scope.repositoryId !== repoId && scope.repositoryId !== null) {
      return null;
    }
    if (!branchRef) {
      return [repositoryMatch, matchKindRank.DefaultBranch, 0];
    }
    if (scope.matchKind === 'Exact') {
      return scope.refName === branchRef
        ? [repositoryMatch, matchKindRank.Exact, 0]
        : null;
    }
    if (!scope.refName || !branchRef.startsWith(scope.refName)) {
      return null;
    }
    return [repositoryMatch, matchKindRank.Prefix, scope.refName.length];
  }

  function getPolicySpecificity(
    policy: PolicyConfiguration,
  ): Specificity | null {
    return (policy.settings.scope as Scope[])
      .map(getScopeSpecificity)
      .filter(isNotNullOrUndefined)
      .reduce<Specificity | null>(
        (best, specificity) =>
          !best || compareSpecificity(specificity, best) > 0
            ? specificity
            : best,
        null,
      );
  }

  // The API does not return the most specific policy first, so rank them
  const policyConfigurations = (
    await (
      await azureApi.policyApi()
    ).getPolicyConfigurations(project, undefined, mergePolicyGuid)
  )
    .filter((policy) => policy.isEnabled !== false)
    .map((policy: PolicyConfiguration) => ({
      policy,
      specificity: getPolicySpecificity(policy),
    }))
    .filter(
      (
        entry,
      ): entry is { policy: PolicyConfiguration; specificity: Specificity } =>
        entry.specificity !== null,
    )
    .sort((a, b) => compareSpecificity(b.specificity, a.specificity))
    .map(({ policy }) => policy.settings as MergeStrategyPolicyConfiguration);

  logger.debug(
    { policyConfigurations },
    // TODO: types (#22198)
    `getMergeMethod(branchRef=${branchRef!}) determining mergeMethod from matched policies`,
  );

  if (policyConfigurations.length) {
    // Prefer a strategy that every matching policy allows, as it works
    // whether Azure DevOps enforces all of them or only the most specific one.
    // If there is none, follow the most specific policy.
    const method =
      findStrategyAllowedByAll(policyConfigurations) ??
      findStrategyAllowedByAll(policyConfigurations.slice(0, 1));
    if (method !== undefined) {
      logger.debug(
        { policyConfigurations },
        `getMergeMethod(branchRef=${branchRef!})=${GitPullRequestMergeStrategy[method]}`,
      );
      return method;
    }
  }

  logger.debug(
    { policyConfigurations },
    // TODO: types (#22198)
    `getMergeMethod(branchRef=${branchRef!})=${GitPullRequestMergeStrategy[GitPullRequestMergeStrategy.NoFastForward]}`,
  );
  return GitPullRequestMergeStrategy.NoFastForward;
}

export async function getPolicyEvaluations(
  project: string,
  artifactId: string,
): Promise<PolicyEvaluationRecord[]> {
  logger.debug(`getPolicyEvaluations(${project}, ${artifactId})`);
  const policyEvaluations = await (
    await azureApi.policyApi()
  ).getPolicyEvaluations(project, artifactId);
  return policyEvaluations;
}

export async function getAllProjectTeams(
  projectId: string,
): Promise<WebApiTeam[]> {
  const allTeams: WebApiTeam[] = [];
  const azureApiCore = await azureApi.coreApi();
  const top = 100;
  let skip = 0;
  let length = 0;

  do {
    const teams = await azureApiCore.getTeams(projectId, undefined, top, skip);
    length = teams.length;
    allTeams.push(...teams);
    skip += top;
  } while (top <= length);

  return allTeams;
}

export async function getItem(
  repoId: string,
  path: string,
  project?: string,
  includeContent?: boolean,
): Promise<GitItem> {
  logger.trace(`getItem(${repoId}, ${path})`);
  const azureApiGit = await azureApi.gitApi();
  return await azureApiGit.getItem(
    repoId,
    path,
    project,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    includeContent,
    undefined,
    undefined,
  );
}

export async function getTrees(
  repoId: string,
  sha1: string,
  project?: string,
): Promise<GitTreeRef> {
  logger.trace(`getTrees(${repoId}, ${sha1})`);
  const azureApiGit = await azureApi.gitApi();
  return await azureApiGit.getTree(repoId, sha1, project);
}
