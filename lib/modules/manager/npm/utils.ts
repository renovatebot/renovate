import { isNullOrUndefined } from '@sindresorhus/is';
import detectIndent from 'detect-indent';
import upath from 'upath';
import { logger } from '../../../logger/index.ts';
import {
  deleteLocalFile,
  readLocalFile,
  writeLocalFile,
} from '../../../util/fs/index.ts';

import { PackageJson } from './schema.ts';
import type { LockFile, ParseLockFileResult } from './types.ts';

export function parseLockFile(lockFile: string): ParseLockFileResult {
  const detectedIndent = detectIndent(lockFile).indent || '  ';

  let lockFileParsed: LockFile | undefined;
  try {
    lockFileParsed = JSON.parse(lockFile);
  } catch (err) {
    logger.warn({ err }, 'Error parsing npm lock file');
  }

  return { detectedIndent, lockFileParsed };
}

export function composeLockFile(lockFile: LockFile, indent: string): string {
  return `${JSON.stringify(lockFile, null, indent)}\n`;
}

/**
 * Reads the `.npmrc` in `dir` as bytes, so that restoring it does not re-encode a file that is not UTF-8.
 */
export async function getNpmrcContent(dir: string): Promise<Buffer | null> {
  const npmrcFilePath = upath.join(dir, '.npmrc');
  let originalNpmrcContent: Buffer | null = null;
  try {
    originalNpmrcContent = await readLocalFile(npmrcFilePath);
  } catch {
    /* v8 ignore next -- needs test */
    originalNpmrcContent = null;
  }
  if (originalNpmrcContent) {
    logger.debug(`npmrc file ${npmrcFilePath} found in repository`);
  }
  return originalNpmrcContent ?? null;
}

export async function updateNpmrcContent(
  dir: string,
  originalContent: string | null,
  additionalLines: string[],
  baseContent: string | null = originalContent,
): Promise<void> {
  const npmrcFilePath = upath.join(dir, '.npmrc');
  const newNpmrc = baseContent
    ? [baseContent, ...additionalLines]
    : additionalLines;
  try {
    const newContent = newNpmrc.join('\n');
    if (newContent !== (originalContent ?? '')) {
      logger.debug(`Writing updated .npmrc file to ${npmrcFilePath}`);
      await writeLocalFile(npmrcFilePath, `${newContent}\n`);
    }
  } catch /* v8 ignore next -- TODO: add test #40625 */ {
    logger.warn('Unable to write custom npmrc file');
  }
}

export async function resetNpmrcContent(
  dir: string,
  originalContent: Buffer | string | null,
): Promise<void> {
  const npmrcFilePath = upath.join(dir, '.npmrc');
  if (isNullOrUndefined(originalContent)) {
    try {
      await deleteLocalFile(npmrcFilePath);
    } catch /* v8 ignore next -- TODO: add test #40625 */ {
      logger.warn('Unable to delete custom npmrc');
    }
  } else {
    try {
      await writeLocalFile(npmrcFilePath, originalContent);
    } catch /* v8 ignore next -- TODO: add test #40625 */ {
      logger.warn('Unable to reset npmrc to original contents');
    }
  }
}

/**
 * Add the host-rule lines to the `.npmrc` in `dir`, run `fn`, and restore the original `.npmrc` afterwards.
 *
 * When `getBaseContent` is given, what it returns for the original `.npmrc` content replaces that content as the base the host-rule lines are appended to.
 *
 * The restore runs in a `finally`, so a package manager that throws cannot leave the injected credentials behind in the working tree.
 */
export async function withNpmrcHostRules<T>(
  dir: string,
  additionalLines: string[],
  fn: (originalNpmrcContent: string | null) => Promise<T>,
  getBaseContent?: (originalNpmrcContent: string | null) => string | undefined,
): Promise<T> {
  const originalBytes = await getNpmrcContent(dir);
  const originalContent = originalBytes?.toString('utf8') ?? null;
  await updateNpmrcContent(
    dir,
    originalContent,
    additionalLines,
    getBaseContent?.(originalContent),
  );
  try {
    return await fn(originalContent);
  } finally {
    await resetNpmrcContent(dir, originalBytes);
  }
}

export async function loadPackageJson(parentDir: string): Promise<PackageJson> {
  const json = await readLocalFile(
    upath.join(parentDir, 'package.json'),
    'utf8',
  );
  const res = PackageJson.safeParse(json);
  if (res.success) {
    return res.data;
  }
  return {};
}
