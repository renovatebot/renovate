import { isNonEmptyArray, isString } from '@sindresorhus/is';
import upath from 'upath';
import { logger } from '../../../logger/index.ts';
import { localPathExists, readLocalFile } from '../../../util/fs/index.ts';
import { Pubspec, PubspecLock } from './schema.ts';

export function parsePubspec(
  fileName: string,
  fileContent: string,
): Pubspec | null {
  const res = Pubspec.safeParse(fileContent);
  if (res.success) {
    return res.data;
  }
  logger.debug({ err: res.error, fileName }, 'Error parsing pubspec.');

  return null;
}

export function parsePubspecLock(
  fileName: string,
  fileContent: string,
): PubspecLock | null {
  const res = PubspecLock.safeParse(fileContent);
  if (res.success) {
    return res.data;
  }
  logger.debug({ err: res.error, fileName }, 'Error parsing pubspec lockfile.');

  return null;
}

/**
 * Resolves the `pubspec.lock` file governing `packageFileName`.
 *
 * Per Dart Pub's workspace rules (`Entrypoint._loadWorkspace`), only packages
 * declaring `resolution: workspace` share an enclosing workspace root's
 * `pubspec.lock`; standalone packages and workspace roots only use a sibling
 * `pubspec.lock`.
 */
export async function findPubspecLockFile(
  packageFileName: string,
  pubspec: Pubspec | null,
): Promise<string | null> {
  if (upath.isAbsolute(packageFileName)) {
    return null;
  }

  const normalizedPath = upath.normalize(packageFileName);
  let dir = upath.parse(normalizedPath).dir;

  if (pubspec?.resolution !== 'workspace') {
    const siblingLockFile = upath.join(dir, 'pubspec.lock');
    return (await localPathExists(siblingLockFile)) ? siblingLockFile : null;
  }

  while (dir !== '') {
    dir = upath.parse(dir).dir;
    const ancestorPubspecPath = upath.join(dir, 'pubspec.yaml');
    const ancestorContent = await readLocalFile(ancestorPubspecPath, 'utf8');
    if (!isString(ancestorContent)) {
      continue;
    }
    const ancestorPubspec = parsePubspec(ancestorPubspecPath, ancestorContent);
    if (!ancestorPubspec) {
      return null;
    }
    if (ancestorPubspec.resolution === 'workspace') {
      continue;
    }
    if (!isNonEmptyArray(ancestorPubspec.workspace)) {
      return null;
    }
    const workspaceLockFile = upath.join(dir, 'pubspec.lock');
    return (await localPathExists(workspaceLockFile))
      ? workspaceLockFile
      : null;
  }

  return null;
}
