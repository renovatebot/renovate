import { lang, query as q } from '@renovatebot/good-enough-parser';
import { coerceArray } from '../../../../util/array.ts';
import { Ctx } from './context.ts';
import { extensionTags } from './extension-tags.ts';
import {
  clearRepoRuleVariables,
  repoRuleCall,
  useRepoRuleAssignment,
} from './repo-rules.ts';
import { literalModuleRules, rules } from './rules.ts';
import type { ResultFragment, RuleFragment } from './types.ts';

const rule = q.alt<Ctx>(
  rules,
  extensionTags,
  useRepoRuleAssignment,
  repoRuleCall,
);

const query = q.tree<Ctx>({
  type: 'root-tree',
  maxDepth: 16,
  search: rule,
});

const literalModuleQuery = q.tree<Ctx>({
  type: 'root-tree',
  maxDepth: 1,
  search: q.alt(
    // Extension tag names can coincide with module rule names.
    q.sym<Ctx>().op('.').sym().tree('wrapped-tree'),
    literalModuleRules,
  ),
});

const starlarkLang = lang.createLang('starlark');

export function parse(input: string): ResultFragment[] {
  clearRepoRuleVariables();

  const parsedResult = starlarkLang.query(input, query, new Ctx(input));
  return coerceArray(parsedResult?.results);
}

export function parseLiteralModuleRules(input: string): RuleFragment[] {
  const result = starlarkLang.query(input, literalModuleQuery, new Ctx(input));
  return coerceArray(result?.results).filter(
    (record) => record.type === 'rule',
  );
}
