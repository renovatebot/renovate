import upath from 'upath';
import type { XmlElement } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import {
  findLocalSiblingOrParent,
  getParentDir,
  getSiblingFileName,
} from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import { DIRECTORY_BUILD_PROPS } from './package-tree.ts';
import { readFileAsXmlDocument } from './util.ts';

export const NUGET_LOCK_FILE = 'packages.lock.json';

const lockFilePathProperty = 'nugetlockfilepath';
const propertyRefRegex = regEx(/\$\((?<name>[^)]*)\)/g);
const parentPropsImportRegex = regEx(
  /GetPathOfFileAbove\(\s*['"]?(?:Directory\.Build\.props|\$\(MSBuildThisFile\))['"]?\s*,\s*['"]?\$\(MSBuildThisFileDirectory\)[\\/]?\.\./i,
);
const logicalOperatorRegex = regEx(/\b(?:and|or)\b/i);
const existsConditionRegex = regEx(/^exists\s*\(.+\)$/i);
const getPathOfFileAboveRegex = regEx(
  /^'?\$\(\[MSBuild\]::GetPathOfFileAbove\(.+\)\)'?$/i,
);

interface LockFilePathDefinition {
  value: string;
  definingFile: string;
}

/**
 * Whether a condition only checks for the existence of the imported file,
 * e.g. `Exists(...)` or `'' != $([MSBuild]::GetPathOfFileAbove(...))`.
 */
function isExistenceCheck(condition: string): boolean {
  const cond = condition.trim();
  if (logicalOperatorRegex.test(cond)) {
    return false;
  }
  if (existsConditionRegex.test(cond)) {
    return true;
  }
  const operands = cond.split('!=').map((operand) => operand.trim());
  return (
    operands.length === 2 &&
    operands.includes("''") &&
    operands.some((operand) => getPathOfFileAboveRegex.test(operand))
  );
}

function isApplicableImport(element: XmlElement): boolean {
  const condition = element.attr.Condition;
  return !condition || isExistenceCheck(condition);
}

function isParentPropsImport(element: XmlElement): boolean {
  const project = element.attr.Project ?? '';
  return (
    element.name === 'Import' &&
    isApplicableImport(element) &&
    parentPropsImportRegex.test(project)
  );
}

interface LockFilePathEvaluation {
  /** Last unconditional definition, an empty string resets the property. */
  value?: string;
  /** Whether the parent `Directory.Build.props` is imported after the last definition. */
  importsParentLast: boolean;
}

/**
 * Evaluate an MSBuild file from top to bottom like MSBuild does.
 * Conditions can't be evaluated, so conditional definitions and imports are ignored.
 */
function evaluateLockFilePath(root: XmlElement): LockFilePathEvaluation {
  const res: LockFilePathEvaluation = { importsParentLast: false };
  root.eachChild((element) => {
    if (element.name === 'PropertyGroup' && !element.attr.Condition) {
      element.eachChild((prop) => {
        if (
          prop.name.toLowerCase() === lockFilePathProperty &&
          !prop.attr.Condition
        ) {
          res.value = prop.val.trim();
          res.importsParentLast = false;
        }
      });
    } else if (isParentPropsImport(element)) {
      res.importsParentLast = true;
    } else if (element.name === 'ImportGroup' && isApplicableImport(element)) {
      res.importsParentLast ||= element
        .childrenNamed('Import')
        .some(isParentPropsImport);
    }
  });
  return res;
}

/**
 * Expand the subset of MSBuild properties that is relevant for locating a lock file.
 * Directories are expanded to paths relative to the project directory.
 */
function expandProperties(
  value: string,
  definingFile: string,
  projectFile: string,
): string | null {
  const project = upath.parse(projectFile);
  const definingDir = upath.relative(project.dir, getParentDir(definingFile));
  const known: Record<string, string> = {
    msbuildthisfiledirectory: `${definingDir || '.'}/`,
    msbuildprojectdirectory: '.',
    msbuildprojectname: project.name,
    msbuildprojectfile: project.base,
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
  // `upath.isAbsolute` doesn't detect drive letters on POSIX
  if (upath.isAbsolute(expanded) || regEx(/^[a-z]:/i).test(expanded)) {
    return null;
  }
  const resolved = getSiblingFileName(projectFile, expanded);
  if (
    resolved === '.' ||
    resolved === '..' ||
    resolved.startsWith('../') ||
    resolved.endsWith('/')
  ) {
    return null;
  }
  return resolved;
}

/**
 * `NuGetLockFilePath` that results from evaluating a `Directory.Build.props`
 * and the parent files it imports.
 */
async function findInDirectoryBuildProps(
  propsFile: string,
): Promise<LockFilePathDefinition | null> {
  const propsDoc = await readFileAsXmlDocument(propsFile);
  if (!propsDoc) {
    return null;
  }
  const { value, importsParentLast } = evaluateLockFilePath(propsDoc);
  if (importsParentLast) {
    const parentFile = await findLocalSiblingOrParent(
      getParentDir(propsFile),
      DIRECTORY_BUILD_PROPS,
    );
    if (parentFile) {
      const parentDefinition = await findInDirectoryBuildProps(parentFile);
      if (parentDefinition) {
        return parentDefinition;
      }
    }
  }
  return value === undefined ? null : { value, definingFile: propsFile };
}

/**
 * Locate the `NuGetLockFilePath` that applies to the project:
 * 1. defined in the project file itself,
 * 2. defined in the closest `Directory.Build.props` or, if that one imports its parent,
 *    in one of its ancestors.
 * An empty value resets the property to the default location.
 */
async function resolveCustomLockFile(
  projectFile: string,
): Promise<string | null> {
  const projectDoc = await readFileAsXmlDocument(projectFile);
  const own = projectDoc ? evaluateLockFilePath(projectDoc).value : undefined;
  if (own !== undefined) {
    return own ? resolveValue(own, projectFile, projectFile) : null;
  }

  const propsFile = await findLocalSiblingOrParent(
    projectFile,
    DIRECTORY_BUILD_PROPS,
  );
  if (!propsFile) {
    return null;
  }
  const definition = await findInDirectoryBuildProps(propsFile);
  if (!definition?.value) {
    return null;
  }
  return resolveValue(definition.value, definition.definingFile, projectFile);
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
