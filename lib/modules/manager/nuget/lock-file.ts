import upath from 'upath';
import type { XmlElement } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import { findUpLocal, getSiblingFileName } from '../../../util/fs/index.ts';
import { resolveRelativePathToRoot } from '../../../util/fs/util.ts';
import { regEx } from '../../../util/regex.ts';
import { DIRECTORY_BUILD_PROPS } from './package-tree.ts';
import { readFileAsXmlDocument } from './util.ts';

export const NUGET_LOCK_FILE = 'packages.lock.json';

const lockFilePathProperty = 'NuGetLockFilePath';
const propertyRefRegex = regEx(/\$\((?<name>[^)]*)\)/g);
const parentPropsImportRegex = regEx(
  /GetPathOfFileAbove\(\s*['"]Directory\.Build\.props['"]/i,
);

/**
 * Last unconditional `NuGetLockFilePath` of an MSBuild file, if any.
 * Conditions can't be evaluated, so conditional definitions are ignored.
 */
function findLockFilePathProperty(root: XmlElement): string | undefined {
  let result: string | undefined;
  for (const group of root.childrenNamed('PropertyGroup')) {
    if (group.attr.Condition) {
      continue;
    }
    for (const prop of group.childrenNamed(lockFilePathProperty)) {
      const value = prop.val.trim();
      if (value && !prop.attr.Condition) {
        result = value;
      }
    }
  }
  return result;
}

/**
 * Expand the subset of MSBuild properties that is relevant for locating a lock file.
 * Directories are expanded to paths relative to a virtual root, which represents the repository root.
 */
function expandProperties(
  value: string,
  definingFile: string,
  projectFile: string,
): string | null {
  const projectDir = upath.dirname(projectFile);
  const known: Record<string, string> = {
    msbuildthisfiledirectory: `/${upath.dirname(definingFile)}/`,
    msbuildprojectdirectory: `/${projectDir}`,
    msbuildprojectname: upath.basename(projectFile, upath.extname(projectFile)),
    msbuildprojectfile: upath.basename(projectFile),
  };
  let unresolved = false;
  const expanded = value.replace(propertyRefRegex, (_, name: string) => {
    const res = known[name.toLowerCase()];
    unresolved ||= res === undefined;
    return res ?? '';
  });
  return unresolved ? null : expanded;
}

function toRepoPath(expanded: string, projectFile: string): string | null {
  const value = expanded.replaceAll('\\', '/');
  if (regEx(/^[a-z]:/i).test(value)) {
    return null;
  }
  const resolved = value.startsWith('/')
    ? upath.normalize(value.replace(regEx(/^\/+/), ''))
    : resolveRelativePathToRoot(projectFile, value);
  if (
    !resolved ||
    resolved === '.' ||
    resolved.endsWith('/') ||
    resolved.startsWith('..')
  ) {
    return null;
  }
  return resolved;
}

/**
 * Locate the `NuGetLockFilePath` that applies to the project:
 * 1. defined in the project file itself,
 * 2. defined in the closest `Directory.Build.props` or, if that one imports its parent,
 *    in one of its ancestors.
 */
async function resolveCustomLockFile(
  projectFile: string,
): Promise<string | null> {
  const projectDoc = await readFileAsXmlDocument(projectFile);
  const own = projectDoc && findLockFilePathProperty(projectDoc);
  if (own) {
    return resolveValue(own, projectFile, projectFile);
  }

  let searchFrom = upath.dirname(projectFile);
  for (;;) {
    const propsFile = await findUpLocal(DIRECTORY_BUILD_PROPS, searchFrom);
    if (!propsFile) {
      return null;
    }
    const propsDoc = await readFileAsXmlDocument(propsFile);
    if (!propsDoc) {
      return null;
    }
    const value = findLockFilePathProperty(propsDoc);
    if (value) {
      return resolveValue(value, propsFile, projectFile);
    }
    const importsParent = propsDoc
      .childrenNamed('Import')
      .some((i) => parentPropsImportRegex.test(i.attr.Project));
    if (!importsParent) {
      return null;
    }
    const propsDir = upath.dirname(propsFile);
    if (propsDir === '.') {
      return null;
    }
    searchFrom = upath.dirname(propsDir);
  }
}

function resolveValue(
  value: string,
  definingFile: string,
  projectFile: string,
): string | null {
  const expanded = expandProperties(value, definingFile, projectFile);
  const res = expanded && toRepoPath(expanded, projectFile);
  if (!res) {
    logger.debug(
      { projectFile, definingFile, value },
      'Could not resolve NuGetLockFilePath, using default lock file location',
    );
    return null;
  }
  return res;
}

/**
 * Repo-relative path of the lock file of a project.
 * Honors `NuGetLockFilePath` and falls back to `packages.lock.json` next to the project.
 */
export async function getLockFileName(projectFile: string): Promise<string> {
  const custom = await resolveCustomLockFile(projectFile);
  return custom ?? getSiblingFileName(projectFile, NUGET_LOCK_FILE);
}
