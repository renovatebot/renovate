import upath from 'upath';
import type { XmlDocument } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import { localPathExists } from '../../../util/fs/index.ts';
import { regEx } from '../../../util/regex.ts';
import { getLowestDotnetTargetFramework } from '../../datasource/nuget/target-framework.ts';
import {
  DIRECTORY_BUILD_PROPS,
  MSBUILD_CENTRAL_FILE,
  NUGET_CENTRAL_FILE,
  getDependentPackageFiles,
} from './package-tree.ts';
import { findTargetFrameworks, readFileAsXmlDocument } from './util.ts';

const projectFileRegex = regEx(/\.(?:cs|vb|fs|sql)proj$/i);

function isSharedPropsFile(packageFile: string): boolean {
  const fileName = upath.basename(packageFile);
  return (
    fileName === NUGET_CENTRAL_FILE ||
    fileName === MSBUILD_CENTRAL_FILE ||
    fileName === DIRECTORY_BUILD_PROPS
  );
}

/**
 * Returns the path of the `Directory.Build.props` file which MSBuild imports for a project, or `null` if there is none.
 */
async function findDirectoryBuildProps(
  projectFile: string,
): Promise<string | null> {
  let dir = upath.dirname(projectFile);
  for (;;) {
    const candidate = upath.join(dir, DIRECTORY_BUILD_PROPS);
    if (await localPathExists(candidate)) {
      return candidate;
    }
    if (dir === '.') {
      return null;
    }
    dir = upath.dirname(dir);
  }
}

/**
 * Returns the target frameworks of a project, from the project file itself or else from its `Directory.Build.props` file.
 */
async function getProjectTargetFrameworks(
  projectFile: string,
  projectXml: XmlDocument | undefined,
): Promise<string[]> {
  if (projectXml) {
    const targetFrameworks = findTargetFrameworks(projectXml);
    if (targetFrameworks.length) {
      return targetFrameworks;
    }
  }

  const directoryBuildProps = await findDirectoryBuildProps(projectFile);
  if (!directoryBuildProps) {
    return [];
  }

  const propsXml = await readFileAsXmlDocument(directoryBuildProps);
  return propsXml ? findTargetFrameworks(propsXml) : [];
}

/**
 * Returns the target frameworks of all projects which use a shared props file, such as `Directory.Packages.props`, or an empty list if any of them has none.
 */
async function getDependentProjectsTargetFrameworks(
  packageFile: string,
): Promise<string[]> {
  let projects: string[];
  try {
    const dependents = await getDependentPackageFiles(packageFile, true);
    projects = dependents.map(({ name }) => name);
  } catch (err) {
    logger.debug(
      { err, packageFile },
      'Failed to find the projects which use this package file',
    );
    return [];
  }

  const targetFrameworks: string[] = [];
  for (const project of projects) {
    const projectXml = await readFileAsXmlDocument(project);
    const projectTargetFrameworks = await getProjectTargetFrameworks(
      project,
      projectXml,
    );
    if (!projectTargetFrameworks.length) {
      return [];
    }
    targetFrameworks.push(...projectTargetFrameworks);
  }
  return targetFrameworks;
}

/**
 * Returns the `%targetFramework` constraint of a package file: the lowest .NET (Core) version that it, or the projects that use it, target.
 */
export async function getTargetFrameworkConstraint(
  packageFile: string,
  parsedXml: XmlDocument,
): Promise<string | null> {
  const targetFrameworks = findTargetFrameworks(parsedXml);
  if (targetFrameworks.length) {
    return getLowestDotnetTargetFramework(targetFrameworks);
  }

  if (projectFileRegex.test(packageFile)) {
    return getLowestDotnetTargetFramework(
      await getProjectTargetFrameworks(packageFile, parsedXml),
    );
  }

  if (isSharedPropsFile(packageFile)) {
    return getLowestDotnetTargetFramework(
      await getDependentProjectsTargetFrameworks(packageFile),
    );
  }

  return null;
}
