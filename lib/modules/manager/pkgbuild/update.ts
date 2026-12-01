import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { regEx } from '../../../util/regex.ts';
import { stripVersionPrefix } from '../../../util/string.ts';
import { isHttpUrl } from '../../../util/url.ts';
import type { UpdateDependencyConfig } from '../types.ts';
import {
  extractArrays,
  extractVariables,
  sourceEntryToUrl,
} from './extract/utils.ts';
import { computeChecksums } from './hash.ts';
import type { ChecksumType, PkgbuildManagerData } from './types.ts';

interface Edit {
  start: number;
  end: number;
  value: string;
}

/**
 * Replace the value of a `name=value` assignment, keeping quotes,
 * trailing comments and line endings.
 * Returns null if the assignment with the old value was not found.
 */
function replaceAssignment(
  content: string,
  name: string,
  oldValue: string,
  newValue: string,
): string | null {
  const assignmentRegex = regEx(
    `^(${RegExp.escape(name)}=["']?)${RegExp.escape(oldValue)}(["']?[ \\t]*(?:#[^\\r\\n]*)?\\r?)$`,
    'm',
  );
  const result = content.replace(
    assignmentRegex,
    (_match, prefix: string, suffix: string) => `${prefix}${newValue}${suffix}`,
  );
  return result === content ? null : result;
}

/**
 * Reset pkgrel to 1
 * According to Arch Linux packaging guidelines, pkgrel should be reset to 1 when pkgver changes
 */
function resetPkgrel(content: string): string {
  return content.replace(
    regEx(/^(?<prefix>pkgrel=["']?)\d+/m),
    (_match, prefix: string) => `${prefix}1`,
  );
}

function applyEdits(content: string, edits: Edit[]): string {
  let result = content;
  for (const { start, end, value } of edits.toSorted(
    (a, b) => b.start - a.start,
  )) {
    result = result.slice(0, start) + value + result.slice(end);
  }
  return result;
}

/**
 * Replace a literal (non-variable) old version in the first entry of every
 * source array, e.g. `source=("https://example.com/foo-1.0.0.tar.gz")`.
 */
function updateLiteralSources(
  content: string,
  oldVersion: string,
  newVersion: string,
): string {
  const edits: Edit[] = [];
  for (const array of extractArrays(content)) {
    const entry = array.entries[0];
    if (array.name === 'source' && entry?.value.includes(oldVersion)) {
      edits.push({
        ...entry,
        value: entry.value.replaceAll(oldVersion, newVersion),
      });
    }
  }
  return applyEdits(content, edits);
}

export async function updateDependency({
  fileContent,
  upgrade,
}: UpdateDependencyConfig<PkgbuildManagerData>): Promise<string | null> {
  logger.trace('pkgbuild.updateDependency()');

  const { newValue, managerData } = upgrade;
  const pkgver = managerData?.pkgver;

  if (!newValue || !pkgver) {
    logger.debug('Missing required data for update');
    return null;
  }

  const newPkgver = stripVersionPrefix(newValue);

  let content = replaceAssignment(fileContent, 'pkgver', pkgver, newPkgver);
  if (!content) {
    logger.debug({ pkgver }, 'pkgver assignment not found');
    return null;
  }

  for (const varName of coerceArray(managerData.versionVariables)) {
    content = replaceAssignment(content, varName, pkgver, newPkgver);
    if (!content) {
      logger.debug({ varName }, 'Version variable assignment not found');
      return null;
    }
  }

  content = resetPkgrel(content);
  content = updateLiteralSources(content, pkgver, newPkgver);

  // Compare every source entry before and after the version bump: entries
  // whose download URL changed need new checksums.
  const oldVars = extractVariables(fileContent);
  const newVars = extractVariables(content);
  const oldArrays = extractArrays(fileContent);
  const newArrays = extractArrays(content);

  const edits: Edit[] = [];
  const primaryArrayIndex = newArrays.findIndex((a) => a.name === 'source');
  let primarySourceChanged = false;

  for (const [arrayIndex, source] of newArrays.entries()) {
    if (source.name !== 'source') {
      continue;
    }

    const checksumArrays = newArrays.filter(
      (a) => a.name !== 'source' && a.suffix === source.suffix,
    );

    for (const [i, entry] of source.entries.entries()) {
      const oldUrl = sourceEntryToUrl(
        oldArrays[arrayIndex].entries[i].value,
        oldVars,
      );
      const newUrl = sourceEntryToUrl(entry.value, newVars);
      if (oldUrl === newUrl) {
        continue;
      }
      if (arrayIndex === primaryArrayIndex && i === 0) {
        primarySourceChanged = true;
      }

      if (checksumArrays.some((a) => a.entries[i]?.value === 'SKIP')) {
        logger.debug({ url: newUrl }, 'Skipping source with SKIP checksum');
        continue;
      }
      if (checksumArrays.length === 0) {
        continue;
      }
      if (!isHttpUrl(newUrl)) {
        logger.debug(
          { url: newUrl },
          'Cannot compute checksums for source - aborting update',
        );
        return null;
      }

      let checksums;
      try {
        checksums = await computeChecksums(newUrl);
      } catch (err) {
        logger.warn(
          { err, url: newUrl },
          'Failed to compute checksums for source - aborting update',
        );
        return null;
      }

      for (const array of checksumArrays) {
        const checksum = array.entries[i];
        if (!checksum) {
          logger.debug(
            { array: `${array.name}${array.suffix}`, index: i },
            'Missing checksum for source - aborting update',
          );
          return null;
        }
        const type = array.name.replace(regEx(/sums$/), '') as ChecksumType;
        edits.push({ ...checksum, value: checksums[type] });
      }
    }
  }

  if (!primarySourceChanged) {
    logger.debug('Source URL is unchanged by the update - aborting update');
    return null;
  }

  return applyEdits(content, edits);
}
