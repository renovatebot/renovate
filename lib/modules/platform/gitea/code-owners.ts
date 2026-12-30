import { isNonEmptyString } from '@sindresorhus/is';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { regEx } from '../../../util/regex.ts';
import type { FileOwnerRule } from '../types.ts';
import type { CodeOwnersOptions } from './types.ts';

/**
 * Splits a CODEOWNERS line into tokens the way Forgejo and Gitea do.
 *
 * Tokens are separated by spaces or tabs, a backslash escapes the next
 * character (and is dropped, so `\.` reaches the regex as `.`) and an
 * unescaped `#` starts a comment.
 */
export function tokenizeCodeOwnersLine(line: string): string[] {
  const tokens = [''];
  let escape = false;
  for (const char of line.trim().replaceAll('\t', ' ')) {
    if (escape) {
      tokens[tokens.length - 1] += char;
      escape = false;
      continue;
    }

    switch (char) {
      case '\\':
        escape = true;
        break;
      case '#':
        return tokens.filter(isNonEmptyString);
      case ' ':
        tokens.push('');
        break;
      default:
        tokens[tokens.length - 1] += char;
    }
  }
  return tokens.filter(isNonEmptyString);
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
 * Converts a glob to a regex the way Gitea 29 does.
 *
 * `minimatch` can't be used, as Gitea's `*` and `?` also match `/`, so `*.md`
 * matches `docs/index.md`.
 */
function globToRegex(glob: string): string {
  let depth = 0;
  return glob.replace(
    regEx(/\\.|\[(?:\\.|[^\]\\])*\]|\*+|[?+.^$()|{},]/g),
    (match) => {
      switch (match[0]) {
        case '*':
          return '.*';
        case '?':
          return '.';
        case '{':
          depth++;
          return '(';
        case '}':
          if (depth === 0) {
            return '\\}';
          }
          depth--;
          return ')';
        case ',':
          return depth > 0 ? '|' : ',';
        case '[':
          // `!` negates a character class, while a leading `^` is a literal
          return match
            .replace(regEx(/^\[(?<negation>!?)\^/), '[$<negation>\\^')
            .replace(regEx(/^\[!/), '[^');
        case '\\':
          return match[1].replace(regEx(/[\\^$.*+?()[\]{}|]/), '\\$&');
        default:
          return `\\${match}`;
      }
    },
  );
}

function isGlob(path: string): boolean {
  return path.startsWith('*') || path.includes('/*');
}

function compileMatcher(
  pattern: string,
  negative: boolean,
  options: CodeOwnersOptions,
): FileOwnerRule['match'] | null {
  const path = options.stripLeadingSlash
    ? pattern.replace(regEx(/^\//), '')
    : pattern;
  const useGlob = options.globsAndSections && isGlob(path);

  try {
    const matcher = regEx(`^${useGlob ? globToRegex(path) : path}$`);
    return (file) => matcher.test(file) !== negative;
  } catch {
    logger.debug({ pattern }, 'CODEOWNERS: ignoring invalid pattern');
    return null;
  }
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
 *
 * With `globsAndSections`, paths starting with `*` or containing `/*` are globs.
 * Rules below a `[Section] @owner` header default to the owners of the header,
 * and only the last matching rule of each section applies.
 */
export function extractRulesFromCodeOwnersLines(
  cleanedLines: string[],
  options: CodeOwnersOptions = {},
): FileOwnerRule[] {
  const rules: FileOwnerRule[] = [];
  const sections = new Map<string, FileOwnerRule['match'][]>();
  let sectionMatchers: FileOwnerRule['match'][] | undefined;
  let sectionOwners: string[] = [];

  for (const line of cleanedLines) {
    const header = options.globsAndSections
      ? regEx(/^\[(?<name>[^\]]+)\](?<owners>[ \t].*)?$/).exec(line)
      : null;
    if (header?.groups) {
      const { name, owners } = header.groups;
      sectionMatchers = coerceArray(sections.get(name));
      sections.set(name, sectionMatchers);
      sectionOwners = tokenizeCodeOwnersLine(owners ?? '');
      continue;
    }

    const [token, ...lineOwners] = tokenizeCodeOwnersLine(line);
    const owners = lineOwners.length ? lineOwners : sectionOwners;
    if (!token || !owners.length) {
      continue;
    }

    const negative = token.startsWith('!');
    const pattern = negative ? token.substring(1) : token;
    const matchesPath = compileMatcher(pattern, negative, options);
    if (!matchesPath) {
      continue;
    }

    // Tracked even when all owners get dropped below, as such a rule still
    // overrides the previous rules of its section.
    const matchers = sectionMatchers;
    const position = matchers?.push(matchesPath);

    const usernames = [
      ...new Set(
        owners
          .map((owner) => toParticipant(owner, options.orgName))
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
      match: (path: string) =>
        matchesPath(path) &&
        !matchers?.slice(position).some((overrides) => overrides(path)),
    });
  }

  return rules;
}
