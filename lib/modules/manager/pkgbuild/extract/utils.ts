import { logger } from '../../../../logger/index.ts';
import { regEx } from '../../../../util/regex.ts';
import type { ArrayEntry, BashArray } from '../types.ts';

/**
 * Extract pkgver from PKGBUILD
 * Handles comments, quotes, and bash variables
 */
export function extractPkgver(content: string): string | null {
  const pkgverRegex = regEx(/^pkgver=(?<pkgver>.+)$/m);
  const match = pkgverRegex.exec(content);
  if (!match?.groups) {
    return null;
  }

  let pkgver = match.groups.pkgver.trim();

  // Remove inline comments (everything after #, but keep the version part before it)
  const commentIndex = pkgver.indexOf('#');
  if (commentIndex !== -1) {
    pkgver = pkgver.substring(0, commentIndex).trim();
  }

  // Remove surrounding quotes
  pkgver = pkgver.replace(regEx(/^["']|["']$/g), '');

  // Skip versions with unresolved bash variables
  if (pkgver.includes('$')) {
    logger.debug(`Skipping version with bash variables: ${pkgver}`);
    return null;
  }

  return pkgver;
}

/**
 * Extract variable definitions from PKGBUILD
 * Extracts standard variables (url, pkgname, pkgver) and all underscore-prefixed
 * custom variables (e.g., _pkgver, _basever, _commit) which are commonly used
 * in source URLs.
 */
export function extractVariables(content: string): Map<string, string> {
  const vars = new Map<string, string>();

  const variableRegex = regEx(
    /^(?<name>url|pkgname|pkgver|_[a-zA-Z_][a-zA-Z0-9_]*)=["']?(?<value>[^"'\r\n#]+)/gm,
  );
  for (const match of content.matchAll(variableRegex)) {
    const { name, value } = match.groups!;
    // first definition wins, like the previous per-variable lookup
    if (!vars.has(name)) {
      vars.set(name, value.trim());
    }
  }

  return vars;
}

/**
 * Expand bash variables in a string using extracted variable values
 * Handles: ${var}, $var, and ${var%-suffix} patterns
 */
export function expandVariables(
  str: string,
  vars: Map<string, string>,
): string {
  let expanded = str;

  // Expand ${var%-suffix} and ${var#prefix} (parameter substitution)
  expanded = expanded.replace(
    regEx(/\$\{(?<name>[a-zA-Z_][a-zA-Z0-9_]*)(?<op>%|#)(?<pattern>.*?)\}/g),
    (match, varName: string, operator: string, operand: string) => {
      const value = vars.get(varName);
      if (!value) {
        return match;
      }

      if (!operand) {
        return value;
      }

      if (operator === '%') {
        return value.endsWith(operand)
          ? value.slice(0, -operand.length)
          : value;
      }
      return value.startsWith(operand) ? value.slice(operand.length) : value;
    },
  );

  // Expand simple ${var}
  expanded = expanded.replace(
    regEx(/\$\{(?<name>[a-zA-Z_][a-zA-Z0-9_]*)\}/g),
    (match, varName: string) => vars.get(varName) ?? match,
  );

  // Expand simple $var
  expanded = expanded.replace(
    regEx(/\$(?<name>[a-zA-Z_][a-zA-Z0-9_]*)/g),
    (match, varName: string) => vars.get(varName) ?? match,
  );

  return expanded;
}

const arrayRegex = regEx(
  /^(?<name>source|sha256sums|sha512sums|b2sums|md5sums)(?<suffix>_\w+)?=\((?<body>[^)]*)\)/gm,
);
const arrayEntryRegex = regEx(
  /'(?<single>[^']*)'|"(?<double>[^"]*)"|(?<comment>#[^\n]*)|(?<bare>[^\s'"()]+)/g,
);

function extractArrayEntries(body: string, offset: number): ArrayEntry[] {
  const entries: ArrayEntry[] = [];
  for (const match of body.matchAll(arrayEntryRegex)) {
    const { single, double, bare } = match.groups!;
    const value = single ?? double ?? bare;
    if (value === undefined) {
      // comment
      continue;
    }
    const start = offset + match.index + (bare === undefined ? 1 : 0);
    entries.push({ value, start, end: start + value.length });
  }
  return entries;
}

/**
 * Extract the `source` and checksum arrays (including architecture-specific ones)
 * together with the position of every entry, in order of appearance.
 */
export function extractArrays(content: string): BashArray[] {
  const arrays: BashArray[] = [];
  for (const match of content.matchAll(arrayRegex)) {
    const { name, suffix = '', body } = match.groups!;
    const bodyOffset = match.index + match[0].length - body.length - 1;
    arrays.push({
      name,
      suffix,
      entries: extractArrayEntries(body, bodyOffset),
    });
  }
  return arrays;
}

/**
 * Turn a `source` entry into its download URL:
 * strips the `name::` prefix and expands bash variables.
 */
export function sourceEntryToUrl(
  entry: string,
  vars: Map<string, string>,
): string {
  const separator = entry.indexOf('::');
  const url = separator === -1 ? entry : entry.substring(separator + 2);
  return expandVariables(url, vars);
}

/**
 * Extract the download URL of the first source entry
 */
export function extractSource(content: string): string | null {
  const source = extractArrays(content).find((a) => a.name === 'source');
  const entry = source?.entries[0];
  if (!entry) {
    return null;
  }

  const sourceUrl = sourceEntryToUrl(entry.value, extractVariables(content));

  if (sourceUrl.includes('$')) {
    logger.debug(`Skipping source URL with unexpanded variables: ${sourceUrl}`);
    return null;
  }

  return sourceUrl;
}
