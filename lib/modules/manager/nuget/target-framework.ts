import upath from 'upath';
import type { XmlDocument } from 'xmldoc';
import * as memCache from '../../../util/cache/memory/index.ts';
import { buildCacheKey } from '../../../util/cache/package/key.ts';
import { findLocalSiblingOrParent } from '../../../util/fs/index.ts';
import { getMatchingFiles } from '../../../util/fs/util.ts';
import { regEx } from '../../../util/regex.ts';
import { getLowestDotnetTargetFramework } from '../../datasource/nuget/target-framework.ts';
import { scm } from '../../platform/scm.ts';
import {
  DIRECTORY_BUILD_PROPS,
  MSBUILD_CENTRAL_FILE,
  NUGET_CENTRAL_FILE,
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
 * Returns the target frameworks of a project, from the project file itself or else from its nearest `Directory.Build.props` file.
 */
async function resolveProjectTargetFrameworks(
  projectFile: string,
  projectXml: XmlDocument | undefined,
): Promise<string[]> {
  if (projectXml) {
    const targetFrameworks = findTargetFrameworks(projectXml);
    if (targetFrameworks.length) {
      return targetFrameworks;
    }
  }

  const directoryBuildProps = await findLocalSiblingOrParent(
    projectFile,
    DIRECTORY_BUILD_PROPS,
  );
  if (!directoryBuildProps) {
    return [];
  }

  const propsXml = await readFileAsXmlDocument(directoryBuildProps);
  return propsXml ? findTargetFrameworks(propsXml) : [];
}

/**
 * Returns the target frameworks of a project, parsing each project file at most once per repository.
 */
async function getProjectTargetFrameworks(
  projectFile: string,
): Promise<string[]> {
  const cacheKey = buildCacheKey(
    'nuget-project-target-frameworks',
    projectFile,
  );
  const cached = memCache.get<string[] | undefined>(cacheKey);
  if (cached) {
    return cached;
  }

  const projectXml = await readFileAsXmlDocument(projectFile);
  const targetFrameworks = await resolveProjectTargetFrameworks(
    projectFile,
    projectXml,
  );
  memCache.set(cacheKey, targetFrameworks);
  return targetFrameworks;
}

/**
 * Returns the target frameworks of all projects in the folder of a shared props file, such as `Directory.Packages.props`, or below it, or an empty list if any of them has none.
 */
async function getDependentProjectsTargetFrameworks(
  packageFile: string,
): Promise<string[]> {
  const dir = upath.dirname(packageFile);
  const pattern =
    dir === '.' ? '**/*.{cs,vb,fs}proj' : `${dir}/**/*.{cs,vb,fs}proj`;
  const projects = getMatchingFiles(pattern, await scm.getFileList());

  const targetFrameworks: string[] = [];
  for (const project of projects) {
    const projectTargetFrameworks = await getProjectTargetFrameworks(project);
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
  // Projects override the target framework of the props files they import, so
  // only the projects themselves tell which target frameworks are used.
  if (isSharedPropsFile(packageFile)) {
    return getLowestDotnetTargetFramework(
      await getDependentProjectsTargetFrameworks(packageFile),
    );
  }

  const targetFrameworks = findTargetFrameworks(parsedXml);
  if (targetFrameworks.length) {
    return getLowestDotnetTargetFramework(targetFrameworks);
  }

  if (projectFileRegex.test(packageFile)) {
    return getLowestDotnetTargetFramework(
      await resolveProjectTargetFrameworks(packageFile, parsedXml),
    );
  }

  return null;
}
