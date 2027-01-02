import type { MergeStrategy } from '../../../config/types.ts';
import type { BranchStatus } from '../../../types/index.ts';
import { getPrBodyStruct } from '../pr-body.ts';
import type { Pr } from '../types.ts';
import type {
  BitbucketBranchState,
  BitbucketMergeStrategy,
  MergeRequestBody,
  PrResponse,
} from './types.ts';

const bitbucketMergeStrategies = new Map<MergeStrategy, BitbucketMergeStrategy>(
  [
    ['squash', 'squash'],
    ['merge-commit', 'merge_commit'],
    ['fast-forward', 'fast_forward'],
  ],
);

export function mergeBodyTransformer(
  mergeStrategy: MergeStrategy | undefined,
): MergeRequestBody {
  const body: MergeRequestBody = {
    close_source_branch: true,
  };

  // The `auto` strategy will use the strategy configured inside Bitbucket.
  if (mergeStrategy && mergeStrategy !== 'auto') {
    body.merge_strategy = bitbucketMergeStrategies.get(mergeStrategy);
  }

  return body;
}

export const prStates = {
  open: ['OPEN'],
  notOpen: ['MERGED', 'DECLINED', 'SUPERSEDED'],
  merged: ['MERGED'],
  closed: ['DECLINED', 'SUPERSEDED'],
  all: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
};

export const buildStates: Record<BranchStatus, BitbucketBranchState> = {
  green: 'SUCCESSFUL',
  red: 'FAILED',
  yellow: 'INPROGRESS',
};

export function prInfo(pr: PrResponse): Pr {
  return {
    number: pr.id,
    bodyStruct: getPrBodyStruct(pr.summary?.raw),
    sourceBranch: pr.source?.branch?.name,
    targetBranch: pr.destination?.branch?.name,
    title: pr.title,
    // v8 ignore start -- TODO: add test #40625
    state: prStates.closed?.includes(pr.state)
      ? 'closed'
      : pr.state?.toLowerCase(),
    // v8 ignore stop
    createdAt: pr.created_on,
  };
}

/**
 * Bitbucket Cloud returns large payloads by default, so we ask only for the fields we read.
 *
 * See https://developer.atlassian.com/cloud/bitbucket/rest/intro/#partial-response
 */
function fieldsFilter(fields: string[]): string {
  return fields.join(',');
}

/**
 * Fields filter for a paginated response.
 *
 * The filter is exclusive, so `next` must be requested explicitly, otherwise pagination stops after the first page.
 */
function pagedFieldsFilter(fields: string[]): string {
  return fieldsFilter(['next', ...fields.map((field) => `values.${field}`)]);
}

const prFields = [
  'id',
  'title',
  'state',
  'links.commits.href',
  'summary.raw',
  'source.branch.name',
  'destination.branch.name',
  'reviewers.display_name',
  'reviewers.uuid',
  'reviewers.nickname',
  'reviewers.account_status',
  'created_on',
  'updated_on',
];

/** Fields of a single pull request. */
export const prFieldsFilter = fieldsFilter(prFields);

/** Fields of a list of pull requests. */
export const prListFieldsFilter = fieldsFilter(
  prFields.map((field) => `values.${field}`),
);

export const branchFieldsFilter = fieldsFilter(['target.hash']);

export const statusesFieldsFilter = pagedFieldsFilter(['key', 'state']);

export const commentsFieldsFilter = pagedFieldsFilter([
  'id',
  'content.raw',
  'user.uuid',
  'user.display_name',
]);

export const tasksFieldsFilter = pagedFieldsFilter([
  'id',
  'state',
  'content.raw',
]);

export const effectiveReviewersFieldsFilter = pagedFieldsFilter([
  'user.uuid',
  'user.display_name',
]);
