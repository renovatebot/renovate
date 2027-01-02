import { isNonEmptyStringAndNotWhitespace, isString } from '@sindresorhus/is';
import type { XmlElement } from 'xmldoc';
import { XmlDocument } from 'xmldoc';
import { logger } from '../../../logger/index.ts';
import { localPathExists } from '../../../util/fs/index.ts';
import { coerceObject } from '../../../util/object.ts';
import { regEx } from '../../../util/regex.ts';
import { DotnetVersionDatasource } from '../../datasource/dotnet-version/index.ts';
import { NugetDatasource } from '../../datasource/nuget/index.ts';
import * as semver from '../../versioning/semver/index.ts';
import { getDep } from '../dockerfile/extract.ts';
import type {
  ExtractConfig,
  PackageDependency,
  PackageFileContent,
} from '../types.ts';
import { extractMsbuildGlobalManifest } from './extract/global-manifest.ts';
import { extractPackagesFromSingleCsharpFile } from './extract/single-csharp-file.ts';
import { getLockFileName } from './lock-file.ts';
import type { DotnetToolsManifest, NugetPackageDependency } from './types.ts';
import {
  applyRegistries,
  findVersion,
  getConfiguredRegistries,
  isXmlElement,
} from './util.ts';

/**
 * https://learn.microsoft.com/nuget/concepts/package-versioning
 * This article mentions that  Nuget 3.x and later tries to restore the lowest possible version
 * regarding to given version range.
 * 1.3.4 equals [1.3.4,)
 */
const elemNames = new Set([
  'PackageReference',
  'PackageVersion',
  'DotNetCliToolReference',
  'GlobalPackageReference',
]);

const propertyGroupContainers = new Set([
  'Choose',
  'When',
  'Otherwise',
  'Target',
]);

function extractRuntimeVersions(
  element: XmlElement,
  deps: PackageDependency[],
  packageVersions: ReadonlySet<XmlElement>,
): void {
  for (const child of element.children.filter(isXmlElement)) {
    if (child.name === 'PropertyGroup') {
      for (const property of child.children.filter(isXmlElement)) {
        if (
          property.name.toLowerCase() !== 'runtimeframeworkversion' ||
          packageVersions.has(property)
        ) {
          continue;
        }
        // The runtime host reads this value verbatim, including whitespace.
        const currentValue = property.val;
        if (
          currentValue === currentValue.trim() &&
          !currentValue.startsWith('v') &&
          semver.isVersion(currentValue)
        ) {
          deps.push({
            datasource: DotnetVersionDatasource.id,
            depName: 'dotnet-runtime',
            depType: 'dotnet-runtime',
            versioning: semver.id,
            currentValue,
          });
        }
      }
    } else if (propertyGroupContainers.has(child.name)) {
      extractRuntimeVersions(child, deps, packageVersions);
    }
  }
}

function extractDepsFromXml(
  xmlNode: XmlDocument,
  packageVersions: Set<XmlElement>,
): NugetPackageDependency[] {
  const results: NugetPackageDependency[] = [];
  const vars = new Map<string, XmlElement>();
  const todo: XmlElement[] = [xmlNode];
  while (todo.length) {
    const child = todo.pop()!;
    const { name, attr } = child;

    if (name === 'ContainerBaseImage') {
      const { depName, ...dep } = getDep(child.val);

      // v8 ignore else -- needs a ContainerBaseImage element with a blank value
      if (isNonEmptyStringAndNotWhitespace(depName)) {
        results.push({ ...dep, depName, depType: 'docker' });
      }
    } else if (elemNames.has(name)) {
      const depName = attr?.Include || attr?.Update;

      if (!depName) {
        continue;
      }

      const dep: NugetPackageDependency = {
        datasource: NugetDatasource.id,
        depType: 'nuget',
        depName,
      };

      let currentValue: string | undefined =
        attr?.Version ??
        attr?.version ??
        child.valueWithPath('Version') ??
        attr?.VersionOverride ??
        child.valueWithPath('VersionOverride');

      if (!isNonEmptyStringAndNotWhitespace(currentValue)) {
        dep.skipReason = 'invalid-version';
      }

      let sharedVariableName: string | undefined;

      currentValue = currentValue
        ?.trim()
        ?.replace(regEx(/^\$\((?<key>\w+)\)$/), (match, key) => {
          sharedVariableName = key;
          const property = vars.get(key);
          if (property?.val) {
            packageVersions.add(property);
            return property.val;
          }
          return match;
        });

      if (sharedVariableName) {
        if (currentValue === `$(${sharedVariableName})`) {
          // this means that be failed to find/replace the variable
          dep.skipReason = 'contains-variable';
        } else {
          dep.sharedVariableName = sharedVariableName;
        }
      }

      dep.currentValue = currentValue;
      results.push(dep);
    } else if (name === 'Sdk') {
      const depName = attr?.Name;
      const version = attr?.Version;
      // if sdk element is present it will always have the Name field but the Version is an optional field
      if (depName && version) {
        results.push({
          depName,
          currentValue: version,
          depType: 'msbuild-sdk',
          datasource: NugetDatasource.id,
        });
      }
    } else if (name === 'Import') {
      const depName = attr?.Sdk;
      const version = attr?.Version;
      if (depName && version) {
        results.push({
          depName,
          currentValue: version,
          depType: 'msbuild-sdk',
          datasource: NugetDatasource.id,
        });
      }
    } else {
      if (name === 'Project') {
        if (attr?.Sdk) {
          const str = attr?.Sdk;
          const [name, version] = str.split('/');
          if (name && version) {
            results.push({
              depName: name,
              depType: 'msbuild-sdk',
              currentValue: version,
              datasource: NugetDatasource.id,
            });
          }
        }

        const propertyGroup = child.childNamed('PropertyGroup');
        if (propertyGroup) {
          for (const propChild of propertyGroup.children) {
            if (isXmlElement(propChild)) {
              const { name } = propChild;
              if (!['Version', 'TargetFramework'].includes(name)) {
                vars.set(name, propChild);
              }
            }
          }
        }
      }

      todo.push(...child.children.filter(isXmlElement));
    }
  }
  return results;
}

export async function extractPackageFile(
  content: string,
  packageFile: string,
  _config: ExtractConfig,
): Promise<PackageFileContent | null> {
  logger.trace(`nuget.extractPackageFile(${packageFile})`);

  const registries = await getConfiguredRegistries(packageFile);

  if (packageFile.endsWith('dotnet-tools.json')) {
    const deps: PackageDependency[] = [];
    let manifest: DotnetToolsManifest;

    try {
      manifest = JSON.parse(content);
    } catch {
      logger.debug({ packageFile }, `Invalid JSON`);
      return null;
    }

    if (manifest.version !== 1) {
      logger.debug({ packageFile }, 'Unsupported dotnet tools version');
      return null;
    }

    for (const depName of Object.keys(coerceObject(manifest.tools))) {
      const tool = manifest.tools[depName];
      const currentValue = tool.version;
      const dep: NugetPackageDependency = {
        depType: 'nuget',
        depName,
        currentValue,
        datasource: NugetDatasource.id,
      };
      // v8 ignore else -- needs a package reference pinned to a non-semver value
      if (isString(currentValue) && semver.isVersion(currentValue)) {
        // This is to avoid nuget versioning pinning to [1.2.3]
        dep.versioning = 'semver';
      }

      applyRegistries(dep, registries);

      deps.push(dep);
    }

    return deps.length ? { deps } : null;
  }

  if (packageFile.endsWith('global.json')) {
    return extractMsbuildGlobalManifest(content, packageFile, registries);
  }

  if (packageFile.endsWith('.cs')) {
    return extractPackagesFromSingleCsharpFile(
      content,
      packageFile,
      registries,
    );
  }

  // Simple xml validation.
  // Should start with `<` and end with `>` after trimming all whitespace
  if (!regEx(/^\s*<.+>$/m).test(content.trim())) {
    logger.debug(`NuGet: Skipping ${packageFile} as it is not XML`);
    return null;
  }

  let deps: PackageDependency[] = [];
  let packageFileVersion: string | undefined;
  try {
    const parsedXml = new XmlDocument(content);
    // A package and the runtime must not both update the same property.
    const packageVersions = new Set<XmlElement>();
    deps = extractDepsFromXml(parsedXml, packageVersions).map((dep) =>
      applyRegistries(dep, registries),
    );
    if (parsedXml.name === 'Project') {
      extractRuntimeVersions(parsedXml, deps, packageVersions);
    }
    packageFileVersion = findVersion(parsedXml)?.val;
  } catch (err) {
    logger.debug({ err, packageFile }, `Failed to parse XML`);
  }

  if (!deps.length) {
    return null;
  }

  const res: PackageFileContent = { deps, packageFileVersion };
  const lockFileName = await getLockFileName(packageFile);
  if (await localPathExists(lockFileName)) {
    res.lockFiles = [lockFileName];
  }
  return res;
}
