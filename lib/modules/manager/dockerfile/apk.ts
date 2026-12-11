import { logger } from '../../../logger/index.ts';
import { ApkDatasource } from '../../datasource/apk/index.ts';
import { parseApkPackageSpec } from '../apk-package-spec.ts';
import type { PackageDependency } from '../types.ts';
import { parseRunCommands } from './run-command.ts';

/**
 * `apk` options which consume the following argument, so that the argument is
 * not mistaken for a package name.
 *
 * Options given as `--opt=value` are a single token, so they need no entry here.
 */
const optionsWithValue = new Set([
  '-X',
  '--repository',
  '-t',
  '--virtual',
  '-p',
  '--root',
  '--arch',
  '--cache-dir',
  '--cache-max-age',
  '--keys-dir',
  '--repositories-file',
  '--progress-fd',
  '--timeout',
  '--wait',
]);

function parseSpec(spec: string): PackageDependency | null {
  const parsed = parseApkPackageSpec(spec);
  if (!parsed) {
    logger.trace({ spec }, 'Skipping unparseable apk package spec');
    return null;
  }

  if (parsed.kind === 'skip') {
    return {
      datasource: ApkDatasource.id,
      depName: parsed.depName,
      skipReason: parsed.skipReason,
    };
  }

  return {
    datasource: ApkDatasource.id,
    depName: parsed.depName,
    currentValue: parsed.currentValue,
    replaceString: parsed.replaceString,
    autoReplaceStringTemplate: parsed.autoReplaceStringTemplate,
  };
}

/** Package specs which are not registry lookups, and so are silently ignored */
function isIgnoredSpec(spec: string): boolean {
  return (
    // conflict markers, e.g. `apk add foo !bar`
    spec.startsWith('!') ||
    // virtual package names, e.g. `apk add .build-deps`
    spec.startsWith('.') ||
    // local or remote `.apk` files, e.g. `apk add ./foo-1.2.3-r0.apk`
    spec.includes('/') ||
    // provider dependencies, e.g. `so:libc.musl-x86_64.so.1`, `cmd:node`
    spec.includes(':')
  );
}

function extractApkAddArgs(tokens: string[]): PackageDependency[] {
  const deps: PackageDependency[] = [];
  let subCommandFound = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.startsWith('-')) {
      if (optionsWithValue.has(token)) {
        i += 1;
      }
      continue;
    }

    if (!subCommandFound) {
      // `apk` accepts global options before the sub-command, so the first
      // non-option token is the sub-command
      if (token !== 'add') {
        return [];
      }
      subCommandFound = true;
      continue;
    }

    if (isIgnoredSpec(token)) {
      logger.trace({ spec: token }, 'Skipping apk package spec');
      continue;
    }

    const dep = parseSpec(token);
    if (dep) {
      deps.push(dep);
    }
  }

  return deps;
}

/**
 * Extracts APK packages pinned by `apk add` in a `RUN` instruction, e.g.
 *
 * ```dockerfile
 * RUN apk add --no-cache \
 *       bash=5.2.37-r2 \
 *       rsyslog=8.2412.0-r1
 * ```
 *
 * @param instruction the full `RUN` instruction, including any line continuations
 * @param escapeChar the Dockerfile escape character, already regex-escaped
 */
export function extractApkDeps(
  instruction: string,
  escapeChar: string,
): PackageDependency[] {
  return parseRunCommands(instruction, escapeChar, ['apk']).flatMap(
    extractApkAddArgs,
  );
}
