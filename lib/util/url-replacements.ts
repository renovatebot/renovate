import { isPlainObject } from '@sindresorhus/is';
import type { UrlReplacement } from '../config/types.ts';
import { logger } from '../logger/index.ts';
import { coerceArray } from './array.ts';
import { isHttpUrlPrefix } from './url.ts';

/**
 * The host types of the requests which `urlReplacements` rewrites.
 */
export const urlReplacementHostTypes: readonly string[] = ['maven'];

/**
 * Returns whether `rule` is an object whose prefixes are both valid url prefixes.
 */
function isValidUrlReplacement(rule: unknown): rule is UrlReplacement {
  return (
    isPlainObject(rule) &&
    isHttpUrlPrefix(rule.matchUrlPrefix) &&
    isHttpUrlPrefix(rule.replaceUrlPrefix)
  );
}

/**
 * Returns whether one of the url prefixes `a` and `b` starts with the other.
 */
function prefixesOverlap(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * Returns whether the `replaceUrlPrefix` of `rule` and the `matchUrlPrefix` of a rule of `rules` overlap, which includes `rule` itself.
 */
function isChainedUrlReplacement(
  rule: UrlReplacement,
  rules: readonly UrlReplacement[],
): boolean {
  return rules.some((other) =>
    prefixesOverlap(rule.replaceUrlPrefix, other.matchUrlPrefix),
  );
}

/**
 * Returns whether the `matchUrlPrefix` of `rule` starts with the `matchUrlPrefix` of one of `earlierRules`.
 */
function isShadowedUrlReplacement(
  rule: UrlReplacement,
  earlierRules: readonly UrlReplacement[],
): boolean {
  return earlierRules.some((earlier) =>
    rule.matchUrlPrefix.startsWith(earlier.matchUrlPrefix),
  );
}

export interface ClassifiedUrlReplacements {
  /** The entries which are no valid rule. */
  invalid: unknown[];
  /** The valid rules whose `replaceUrlPrefix` overlaps the `matchUrlPrefix` of a valid rule, including their own. */
  chained: UrlReplacement[];
  /** The valid, unchained rules whose `matchUrlPrefix` starts with the `matchUrlPrefix` of an earlier valid, unchained rule. */
  shadowed: UrlReplacement[];
  /** The rules which apply, in config order. */
  active: UrlReplacement[];
}

/**
 * Sorts the `urlReplacements` entries into invalid, chained, shadowed and active rules, keeping their order.
 */
export function classifyUrlReplacements(
  rules: unknown[] | null | undefined,
): ClassifiedUrlReplacements {
  const entries = coerceArray(rules);
  const invalid = entries.filter((rule) => !isValidUrlReplacement(rule));
  const valid = entries.filter(isValidUrlReplacement);
  const chained = valid.filter((rule) => isChainedUrlReplacement(rule, valid));
  const unchained = valid.filter((rule) => !chained.includes(rule));
  const shadowed = unchained.filter((rule, index) =>
    isShadowedUrlReplacement(rule, unchained.slice(0, index)),
  );
  const active = unchained.filter((rule) => !shadowed.includes(rule));
  return { invalid, chained, shadowed, active };
}

/**
 * Returns the active rules of `rules`, and logs a warning once for each other entry.
 */
export function getUrlReplacements(
  rules: UrlReplacement[] | undefined,
): UrlReplacement[] {
  const { invalid, chained, shadowed, active } = classifyUrlReplacements(rules);
  for (const rule of invalid) {
    logger.once.warn({ rule }, 'urlReplacements: ignoring an invalid rule');
  }
  for (const rule of chained) {
    logger.once.warn(
      { rule },
      'urlReplacements: ignoring a rule whose replaceUrlPrefix overlaps a matchUrlPrefix',
    );
  }
  for (const rule of shadowed) {
    logger.once.warn(
      { rule },
      'urlReplacements: ignoring a rule whose matchUrlPrefix an earlier rule matches',
    );
  }
  return active;
}
