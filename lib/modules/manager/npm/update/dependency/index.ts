import { isArray, isNonEmptyStringAndNotWhitespace } from '@sindresorhus/is';
import { dequal } from 'dequal';
import { logger } from '../../../../../logger/index.ts';
import { regEx } from '../../../../../util/regex.ts';
import { matchAt, replaceAt } from '../../../../../util/string.ts';
import type { UpdateDependencyConfig, Upgrade } from '../../../types.ts';
import {
  isDevEnginesDepType,
  pnpmWorkspaceOverrides,
} from '../../dep-types.ts';
import { getReferencedCatalog } from '../../extract/common/catalogs.ts';
import type {
  DependenciesMeta,
  NpmPackage,
  OverrideDependency,
  RecursiveOverride,
} from '../../extract/types.ts';
import type { NpmDepType, NpmManagerData } from '../../types.ts';
import { getNewGitValue, getNewNpmAliasValue } from './common.ts';
import { updatePnpmWorkspaceDependency } from './pnpm.ts';
import { updateYarnrcCatalogDependency } from './yarn.ts';

function renameObjKey(
  oldObj: DependenciesMeta,
  oldKey: string,
  newKey: string,
): DependenciesMeta {
  const keys = Object.keys(oldObj);
  return keys.reduce((acc, key) => {
    if (key === oldKey) {
      acc[newKey] = oldObj[oldKey];
    } else {
      acc[key] = oldObj[key];
    }
    return acc;
  }, {} as DependenciesMeta);
}

function replaceAsString(
  parsedContents: NpmPackage,
  fileContent: string,
  depType:
    NpmDepType | 'dependenciesMeta' | 'packageManager' | 'pnpm.overrides',
  depName: string,
  oldValue: string,
  newValue: string,
  parents?: string[],
): string {
  if (depType === 'packageManager') {
    parsedContents[depType] = newValue;
  } else if (depType === 'pnpm.overrides') {
    const overrides = parsedContents.pnpm!.overrides!;
    if (depName === oldValue && getReferencedCatalog(overrides[depName])) {
      // The old value is the name of an override which references a catalog
      overrides[newValue] = overrides[depName];
      delete overrides[depName];
    } else {
      overrides[depName] = newValue;
    }
  } else if (depName === oldValue) {
    // The old value is the name of the dependency itself
    delete Object.assign(parsedContents[depType]!, {
      [newValue]: parsedContents[depType]![oldValue],
    })[oldValue];
  } else if (depType === 'dependenciesMeta') {
    // v8 ignore else -- TODO: add test #40625
    if (oldValue !== newValue) {
      parsedContents.dependenciesMeta = renameObjKey(
        // TODO #22198
        parsedContents.dependenciesMeta!,
        oldValue,
        newValue,
      );
    }
  } else if (parents && depType === 'overrides') {
    // there is an object as a value in overrides block
    const { depObjectReference, overrideDepName } = overrideDepPosition(
      parsedContents[depType]!,
      parents,
      depName,
    );
    // v8 ignore else -- TODO: add test #40625
    if (depObjectReference) {
      depObjectReference[overrideDepName] = newValue;
    }
  } else {
    // The old value is the version of the dependency
    parsedContents[depType]![depName] = newValue;
  }
  // Look for the old version number
  const searchString = `"${oldValue}"`;
  let newString = `"${newValue}"`;

  const escapedDepName = RegExp.escape(depName);
  const patchRe = regEx(`^(patch:${escapedDepName}@(npm:)?).*#`);
  const match = patchRe.exec(oldValue);
  if (match && depType === 'resolutions') {
    const patch = oldValue.replace(match[0], `${match[1]}${newValue}#`);
    parsedContents[depType]![depName] = patch;
    newString = `"${patch}"`;
  }

  // Skip ahead to depType section
  let searchIndex = fileContent.indexOf(`"${depType}"`) + depType.length;
  logger.trace(`Starting search at index ${searchIndex}`);
  // Iterate through the rest of the file
  for (; searchIndex < fileContent.length; searchIndex += 1) {
    // First check if we have a hit for the old version
    if (matchAt(fileContent, searchIndex, searchString)) {
      logger.trace(`Found match at index ${searchIndex}`);
      // Now test if the result matches
      const testContent = replaceAt(
        fileContent,
        searchIndex,
        searchString,
        newString,
      );
      // Compare the parsed JSON structure of old and new
      if (dequal(parsedContents, JSON.parse(testContent))) {
        return testContent;
      }
    }
  }
  // v8 ignore next -- TODO: add test #40625
  throw new Error();
}

function updateDevEnginesDependency({
  fileContent,
  upgrade,
}: Pick<UpdateDependencyConfig<NpmManagerData>, 'fileContent' | 'upgrade'>):
  string | null {
  const { depType, depName, newValue, managerData } = upgrade;
  /* v8 ignore if -- defensive: dispatcher already filtered */
  if (!depName || !newValue || !isDevEnginesDepType(depType)) {
    return null;
  }
  const subKey: 'runtime' | 'packageManager' =
    depType === 'devEngines.runtime' ? 'runtime' : 'packageManager';
  try {
    const parsedContents: NpmPackage = JSON.parse(fileContent);
    const block = parsedContents.devEngines?.[subKey];
    if (!block) {
      logger.warn(
        { depName, depType },
        'No devEngines block found; this is likely an extraction error.',
      );
      return null;
    }
    let oldVersion: string | undefined;
    if (isArray(block)) {
      const idx = managerData?.devEnginesIndex;
      if (typeof idx !== 'number') {
        logger.warn(
          { depName, depType },
          'No devEngines index found; this is likely an extraction error.',
        );
        return null;
      }
      const item = block[idx];
      if (!item || item.name !== depName) {
        logger.warn(
          {
            actualName: item?.name,
            depName,
            depType,
            devEnginesIndex: idx,
          },
          'No matching devEngines dependency found; this is likely an extraction error.',
        );
        return null;
      }
      oldVersion = item.version;
      item.version = newValue;
    } else {
      if (block.name !== depName) {
        logger.warn(
          { actualName: block.name, depName, depType },
          'No matching devEngines dependency found; this is likely an extraction error.',
        );
        return null;
      }
      oldVersion = block.version;
      block.version = newValue;
    }
    /* v8 ignore if -- defensive: extract filters out version-less items */
    if (oldVersion === undefined) {
      return null;
    }
    if (oldVersion === newValue) {
      return fileContent;
    }
    const searchString = JSON.stringify(oldVersion);
    const newString = JSON.stringify(newValue);
    const anchor = '"devEngines"';
    let searchIndex = fileContent.indexOf(anchor);
    /* v8 ignore if -- defensive: extract verified devEngines presence */
    if (searchIndex === -1) {
      return null;
    }
    searchIndex += anchor.length;
    for (; searchIndex < fileContent.length; searchIndex += 1) {
      if (matchAt(fileContent, searchIndex, searchString)) {
        const testContent = replaceAt(
          fileContent,
          searchIndex,
          searchString,
          newString,
        );
        if (dequal(parsedContents, JSON.parse(testContent))) {
          return testContent;
        }
      }
    }
    /* v8 ignore next -- defensive: oldVersion guaranteed to appear in JSON */
    return null;
  } catch (err) {
    logger.warn({ err }, 'updateDevEnginesDependency error');
    return null;
  }
}

export function updateDependency({
  fileContent,
  packageFile: packageFileName,
  upgrade,
}: UpdateDependencyConfig<NpmManagerData>): string | null {
  if (
    upgrade.depType?.startsWith('pnpm.catalog') ||
    upgrade.depType === pnpmWorkspaceOverrides
  ) {
    return updatePnpmWorkspaceDependency({
      fileContent,
      packageFile: packageFileName,
      upgrade,
    });
  }
  if (upgrade.depType?.startsWith('yarn.catalog')) {
    return updateYarnrcCatalogDependency({
      fileContent,
      packageFile: packageFileName,
      upgrade,
    });
  }
  if (isDevEnginesDepType(upgrade.depType)) {
    return updateDevEnginesDependency({ fileContent, upgrade });
  }

  const { depType, managerData } = upgrade;
  // TODO #22198
  const depName = managerData?.key ?? upgrade.depName!;
  let { newValue } = upgrade;

  newValue = getNewGitValue(upgrade) ?? newValue;
  newValue = getNewNpmAliasValue(newValue, upgrade) ?? newValue;

  logger.debug(`npm.updateDependency(): ${depType}.${depName} = ${newValue}`);
  try {
    const parsedContents: NpmPackage = JSON.parse(fileContent);
    let overrideDepParents: string[] | undefined = undefined;
    // Save the old version
    let oldVersion: string | undefined;
    if (depType === 'packageManager') {
      oldVersion = parsedContents[depType];
      newValue = `${depName}@${newValue}`;
    } else if (isOverrideObject(upgrade)) {
      overrideDepParents = managerData?.parents;
      // v8 ignore else -- TODO: add test #40625
      if (overrideDepParents) {
        // old version when there is an object as a value in overrides block
        const { depObjectReference, overrideDepName } = overrideDepPosition(
          parsedContents.overrides!,
          overrideDepParents,
          depName,
        );
        // v8 ignore else -- TODO: add test #40625
        if (depObjectReference) {
          oldVersion = depObjectReference[overrideDepName]!;
        }
      }
    } else if (depType === 'pnpm.overrides') {
      oldVersion = parsedContents.pnpm?.overrides?.[depName];
    } else {
      oldVersion = parsedContents[depType as NpmDepType]![depName] as string;
    }
    const isNameUnchanged = !upgrade.newName || upgrade.newName === depName;
    if (oldVersion === newValue && isNameUnchanged) {
      logger.trace('Version is already updated');
      return fileContent;
    }

    // TODO #22198
    let newFileContent: string;
    if (upgrade.newName && upgrade.replacementApproach === 'alias') {
      newFileContent = replaceAsString(
        parsedContents,
        fileContent,
        depType as NpmDepType,
        depName,
        oldVersion!,
        `npm:${upgrade.newName}@${newValue}`,
        overrideDepParents,
      );
    } else {
      newFileContent = replaceAsString(
        parsedContents,
        fileContent,
        depType as NpmDepType,
        depName,
        oldVersion!,
        newValue!,
        overrideDepParents,
      );
      if (upgrade.newName && upgrade.newName !== depName) {
        newFileContent = replaceAsString(
          parsedContents,
          newFileContent,
          depType as NpmDepType,
          depName,
          depName,
          upgrade.newName,
          overrideDepParents,
        );
      }
    }
    /* v8 ignore next -- needs test */
    if (!newFileContent) {
      logger.debug(
        { fileContent, parsedContents, depType, depName, newValue },
        'Warning: updateDependency error',
      );
      return fileContent;
    }

    // The upgrade of a `catalog:` reference only renames that reference
    if (parsedContents?.resolutions && !getReferencedCatalog(newValue)) {
      let depKey: string | undefined;
      if (parsedContents.resolutions[depName]) {
        depKey = depName;
      } else if (parsedContents.resolutions[`**/${depName}`]) {
        depKey = `**/${depName}`;
      }
      if (depKey) {
        /* v8 ignore next -- needs test */
        if (parsedContents.resolutions[depKey] !== oldVersion) {
          logger.debug(
            {
              depName,
              depKey,
              oldVersion,
              resolutionsVersion: parsedContents.resolutions[depKey],
            },
            'Upgraded dependency exists in yarn resolutions but is different version',
          );
        }
        newFileContent = replaceAsString(
          parsedContents,
          newFileContent,
          'resolutions',
          depKey,
          // TODO #22198
          parsedContents.resolutions[depKey]!,
          // TODO #22198
          newValue!,
        );
        if (upgrade.newName && upgrade.newName !== depName) {
          if (depKey === `**/${depName}`) {
            // handles the case where a replacement is in a resolution
            upgrade.newName = `**/${upgrade.newName}`;
          }
          newFileContent = replaceAsString(
            parsedContents,
            newFileContent,
            'resolutions',
            depKey,
            depKey,
            upgrade.newName,
          );
        }
      }
    }
    if (parsedContents?.dependenciesMeta && !getReferencedCatalog(newValue)) {
      for (const [depKey] of Object.entries(parsedContents.dependenciesMeta)) {
        if (depKey.startsWith(`${depName}@`)) {
          newFileContent = replaceAsString(
            parsedContents,
            newFileContent,
            'dependenciesMeta',
            depName,
            depKey,
            // TODO: types (#22198)
            `${depName}@${newValue}`,
          );
        }
      }
    }
    return newFileContent;
  } catch (err) {
    logger.debug({ err }, 'updateDependency error');
    return null;
  }
}

function overrideDepPosition(
  overrideBlock: OverrideDependency,
  parents: string[],
  depName: string,
): {
  depObjectReference: Record<string, string>;
  overrideDepName: string;
} {
  // get override dep position when its nested in an object
  const lastParent = parents.at(-1);
  let overrideDep: OverrideDependency = overrideBlock;
  for (const parent of parents) {
    // v8 ignore else -- TODO: add test #40625
    if (overrideDep) {
      overrideDep = overrideDep[parent] as Record<string, RecursiveOverride>;
    }
  }
  const overrideDepName = depName === lastParent ? '.' : depName;
  const depObjectReference = overrideDep as Record<string, string>;
  return { depObjectReference, overrideDepName };
}

function isOverrideObject(upgrade: Upgrade<NpmManagerData>): boolean {
  return (
    isArray(upgrade.managerData?.parents, isNonEmptyStringAndNotWhitespace) &&
    upgrade.depType === 'overrides'
  );
}
