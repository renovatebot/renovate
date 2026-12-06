import { isString } from '@sindresorhus/is';
import { minimatch } from './minimatch.ts';
import { regEx } from './regex.ts';

export type StringMatchPredicate = (s: string) => boolean;

export function isDockerDigest(input: string): boolean {
  return regEx(/^sha256:[a-f0-9]{64}$/i).test(input);
}

// The keys are user supplied patterns, so the records have no prototype: a pattern such as `constructor` must not resolve to an inherited property.
const regexPredicateCache: Partial<
  Record<string, StringMatchPredicate | null>
> = Object.create(null);
const regexOrGlobPredicateCache: Partial<Record<string, StringMatchPredicate>> =
  Object.create(null);

export function getRegexOrGlobPredicate(pattern: string): StringMatchPredicate {
  const cached = regexOrGlobPredicateCache[pattern];
  if (cached) {
    return cached;
  }

  const predicate = createRegexOrGlobPredicate(pattern);
  regexOrGlobPredicateCache[pattern] = predicate;
  return predicate;
}

function createRegexOrGlobPredicate(pattern: string): StringMatchPredicate {
  const regExPredicate = getRegexPredicate(pattern);
  if (regExPredicate) {
    return regExPredicate;
  }

  const mm = minimatch(pattern, { dot: true, nocase: true });
  return (x: string): boolean => mm.match(x);
}

export function matchRegexOrGlob(input: string, pattern: string): boolean {
  if (pattern === '*') {
    return true;
  }
  const predicate = getRegexOrGlobPredicate(pattern);
  return predicate(input);
}

export function matchRegexOrGlobList(
  input: string,
  patterns: string[],
): boolean {
  if (!patterns.length) {
    return false;
  }

  // Some positive pattern must match, if there are any, and every negative pattern must be true
  let hasPositivePattern = false;
  let positiveMatched = false;
  for (const pattern of patterns) {
    if (!pattern.startsWith('!')) {
      hasPositivePattern = true;
      positiveMatched ||= matchRegexOrGlob(input, pattern);
    } else if (!matchRegexOrGlob(input, pattern)) {
      return false;
    }
  }

  return positiveMatched || !hasPositivePattern;
}

export function anyMatchRegexOrGlobList(
  inputs: string[],
  patterns: string[],
): boolean {
  return inputs.some((input) => matchRegexOrGlobList(input, patterns));
}

export const UUIDRegex = regEx(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
);

const configValStart = regEx(/^!?\//);
const configValEnd = regEx(/\/i?$/);

export function isRegexMatch(input: unknown): input is string {
  return (
    isString(input) && configValStart.test(input) && configValEnd.test(input)
  );
}

function parseRegexMatch(input: string): RegExp | null {
  try {
    const regexString = input
      .replace(configValStart, '')
      .replace(configValEnd, '');
    return input.endsWith('i') ? regEx(regexString, 'i') : regEx(regexString);
  } catch {
    // no-op
  }
  return null;
}

export function getRegexPredicate(input: string): StringMatchPredicate | null {
  const cached = regexPredicateCache[input];
  if (cached !== undefined) {
    return cached;
  }

  const predicate = createRegexPredicate(input);
  regexPredicateCache[input] = predicate;
  return predicate;
}

function createRegexPredicate(input: string): StringMatchPredicate | null {
  if (isRegexMatch(input)) {
    const configRegex = parseRegexMatch(input);
    if (configRegex) {
      const isPositive = !input.startsWith('!');
      return (x: string): boolean => {
        const res = configRegex.test(x);
        return isPositive ? res : !res;
      };
    }
  }
  return null;
}
