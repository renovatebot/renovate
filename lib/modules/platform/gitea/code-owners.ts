import { logger } from '../../../logger/index.ts';
import { regEx } from '../../../util/regex.ts';
import type { FileOwnerRule } from '../types.ts';

/**
 * Splits a CODEOWNERS line into tokens the way Forgejo and Gitea do.
 *
 * Tokens are separated by spaces or tabs, a backslash escapes the next
 * character (and is dropped, so `\.` reaches the regex as `.`) and an
 * unescaped `#` starts a comment.
 */
export function tokenizeCodeOwnersLine(line: string): string[] {
  const tokens: string[] = [];
  let escape = false;
  let token = '';
  for (const char of line.trim().replaceAll('\t', ' ')) {
    if (escape) {
      token += char;
      escape = false;
    } else if (char === '\\') {
      escape = true;
    } else if (char === '#') {
      break;
    } else if (char === ' ') {
      if (token.length) {
        tokens.push(token);
        token = '';
      }
    } else {
      token += char;
    }
  }
  if (token.length) {
    tokens.push(token);
  }
  return tokens;
}

/**
 * Converts a CODEOWNERS owner to a Renovate reviewer or assignee.
 *
 * `@org/team` becomes `team:<team>`, which `addReviewers()` requests as a team
 * reviewer. The API only resolves teams of the repository's organization, so
 * teams of any other organization are dropped.
 */
function toParticipant(
  owner: string,
  orgName: string | undefined,
): string | null {
  if (!owner.includes('/')) {
    return owner;
  }

  const parts = owner.replace(regEx(/^@/), '').split('/');
  if (
    parts.length === 2 &&
    orgName &&
    parts[0].toLowerCase() === orgName.toLowerCase()
  ) {
    return `team:${parts[1]}`;
  }

  logger.debug({ owner }, 'CODEOWNERS: ignoring team of another organization');
  return null;
}

/**
 * Parses CODEOWNERS lines with Forgejo / Gitea semantics.
 *
 * Unlike the gitignore style globs of GitHub and GitLab, each path is a Go
 * regular expression anchored as `^<path>$`, and a leading `!` matches every
 * file the expression does not match. Every matching rule adds its owners,
 * which is how Renovate already combines rules. Lines without owners, with an
 * invalid expression, or whose owners all get dropped are skipped, as Forgejo
 * does.
 */
export function extractRulesFromCodeOwnersLines(
  cleanedLines: string[],
  orgName?: string,
): FileOwnerRule[] {
  const rules: FileOwnerRule[] = [];

  for (const line of cleanedLines) {
    const [token, ...owners] = tokenizeCodeOwnersLine(line);
    if (!token || !owners.length) {
      continue;
    }

    const negative = token.startsWith('!');
    const pattern = negative ? token.substring(1) : token;

    let matcher: RegExp;
    try {
      matcher = regEx(`^${pattern}$`);
    } catch {
      logger.debug({ pattern }, 'CODEOWNERS: ignoring invalid regex');
      continue;
    }

    const usernames = [
      ...new Set(
        owners
          .map((owner) => toParticipant(owner, orgName))
          .filter((owner) => owner !== null),
      ),
    ];
    if (!usernames.length) {
      continue;
    }

    rules.push({
      pattern: token,
      usernames,
      score: pattern.length,
      match: (path: string) => matcher.test(path) !== negative,
    });
  }

  return rules;
}
