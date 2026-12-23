import type { parser } from '@renovatebot/good-enough-parser';
import { query as q } from '@renovatebot/good-enough-parser';
import { regEx } from '../../../../util/regex.ts';
import { kvParams } from './common.ts';
import type { Ctx } from './context.ts';

// For the purpose of parsing bazel module files in Renovate, we consider a rule
// to be any "direct function application". For example:
//
//     bazel_dep(name = "platforms", version = "0.0.11")
//     ^^^^^^^^^ --> the "rule"
//
// In bazel, rules have typically a more narrow definition. However:
// - They are syntactically indistinguishable from, say, macros.
// - In informal speech, "rule" is often used as umbrella term.

const moduleRules = [
  'archive_override',
  'bazel_dep',
  'git_override',
  'local_path_override',
  'single_version_override',
];

function ruleQuery(
  namePattern: string,
  options: q.TreeBuilderOptions<Ctx>,
): q.QueryBuilder<Ctx, parser.Tree> {
  return q
    .sym<Ctx>(regEx(namePattern), (ctx, token) => ctx.startRule(token.value))
    .tree({ type: 'wrapped-tree', maxDepth: 1, ...options });
}

export const rules = ruleQuery(
  `^${[...moduleRules, 'git_repository', 'new_git_repository'].join('|')}$`,
  {
    search: kvParams,
    postHandler: (ctx) => ctx.endRule(),
  },
);

const ignoredTokens = new Set(['_start', 'comment', 'newline', 'whitespace']);

function addLiteralArguments(ctx: Ctx, tree: parser.Tree): Ctx {
  const tokens = tree.children.filter(({ type }) => !ignoredTokens.has(type));
  let start = 0;
  for (const [index, token] of tokens.entries()) {
    if (
      token.type !== '_end' &&
      !(token.type === 'operator' && token.value === ',')
    ) {
      continue;
    }

    // A string followed by an expression is only a prefix of the argument.
    const [name, assign, value, extra] = tokens.slice(start, index);
    start = index + 1;
    if (
      name?.type === 'symbol' &&
      assign?.type === 'operator' &&
      assign.value === '=' &&
      value?.type === 'string-tree' &&
      !extra
    ) {
      const text = value.children[1];
      if (text?.type === 'string-value') {
        ctx.startAttribute(name.value).addString(text.value);
      }
    }
  }
  return ctx.endRule();
}

export const literalModuleRules = ruleQuery(
  `^(?:${[...moduleRules, 'multiple_version_override'].join('|')})$`,
  {
    startsWith: '(',
    endsWith: ')',
    postHandler: addLiteralArguments,
  },
);
