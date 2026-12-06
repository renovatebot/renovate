import ignore from 'ignore';
import { regEx } from '../../util/regex.ts';
import type { FileOwnerRule, Platform } from './types.ts';

function extractOwnersFromLine(line: string): FileOwnerRule {
  const [pattern, ...usernames] = line.split(regEx(/\s+/));
  const matchPattern = ignore().add(pattern);
  return {
    usernames,
    pattern,
    score: pattern.length,
    match: (path: string) => matchPattern.ignores(path),
  };
}

/**
 * Behavior used for platforms which do not implement these members themselves.
 * `setPlatformApi` merges the selected platform on top of these, so consumers
 * never have to guard the call.
 */
export const platformDefaults = {
  applyRepoConfig: () => undefined,
  getIssue: () => Promise.resolve(null),
  getVulnerabilityAlerts: () => Promise.resolve([]),
  getBranchForceRebase: () => Promise.resolve(false),
  refreshPr: () => Promise.resolve(),
  expandGroupMembers: (reviewersOrAssignees) =>
    Promise.resolve(reviewersOrAssignees),
  filterUnavailableUsers: (users) => Promise.resolve(users),
  labelCharLimit: () => 50,
  extractRulesFromCodeOwnersLines: (cleanedLines) =>
    cleanedLines.map(extractOwnersFromLine),
} satisfies Partial<Platform>;
