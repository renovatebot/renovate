import type { ReleaseType } from 'semver';
import semver from 'semver';
import { logger } from '../../../logger/index.ts';
import { regEx } from '../../../util/regex.ts';
import type {
  BumpPackageVersionResult,
  UpdateDependencyConfig,
} from '../types.ts';

export function bumpPackageVersion(
  content: string,
  currentValue: string,
  bumpVersion: ReleaseType,
): BumpPackageVersionResult {
  logger.debug(
    { bumpVersion, currentValue },
    'Checking if we should bump build.sbt version',
  );
  let bumpedContent = content;
  const bumpedVersion = semver.inc(currentValue, bumpVersion);
  if (!bumpedVersion) {
    logger.warn('Version incremental failed');
    return { bumpedContent };
  }
  bumpedContent = content.replace(
    regEx(/^(?<prefix>version\s*:=\s*).*$/m),
    `$<prefix>"${bumpedVersion}"`,
  );

  if (bumpedContent === content) {
    logger.debug('Version was already bumped');
  } else {
    logger.debug(`Bumped build.sbt version to ${bumpedVersion}`);
  }

  return { bumpedContent };
}

/**
 * Builds a regex matching the assignment of a shared version variable.
 * For dotted names (e.g. `versions.example`, defined as `example = "1.0"`
 * inside `new { ... }`), only the last segment appears at the assignment site.
 */
function sharedVariablePattern(
  sharedVariableName: string,
  currentValue: string,
): RegExp {
  const name = sharedVariableName.split('.').pop()!;
  return regEx(
    `\\b${RegExp.escape(name)}(\\s*:\\s*String)?\\s*=\\s*"${RegExp.escape(currentValue)}"`,
    'g',
  );
}

export function updateDependency({
  fileContent,
  upgrade,
}: UpdateDependencyConfig): string | null {
  const { depName, newName, currentValue, newValue, sharedVariableName } =
    upgrade;

  let updatedContent = fileContent;

  const [groupId, artifactId] = depName!.split(':', 2);

  // Update the version
  if (newValue && currentValue && newValue !== currentValue) {
    // Handle Scala version updates early (depName is 'scala', not 'groupId:artifactId')
    if (depName === 'scala') {
      if (sharedVariableName) {
        logger.debug(
          { depName, sharedVariableName, currentValue, newValue },
          'Updating Scala version in shared variable',
        );

        const patternSharedVariable = sharedVariablePattern(
          sharedVariableName,
          currentValue,
        );

        updatedContent = updatedContent.replaceAll(
          patternSharedVariable,
          (match) => {
            return match.replace(currentValue, newValue);
          },
        );
      } else {
        logger.debug(
          { depName, currentValue, newValue },
          'Updating Scala version',
        );
        const pattern = regEx(
          `(scalaVersion\\s*:=\\s*)"${RegExp.escape(currentValue)}"`,
          'g',
        );
        updatedContent = updatedContent.replaceAll(pattern, `$1"${newValue}"`);
      }
      // Early return, no replacement expected for Scala version updates
      return updatedContent;
    }

    if (sharedVariableName) {
      logger.debug(
        { depName, sharedVariableName, currentValue, newValue },
        'Updating version in shared variable for sbt dependency',
      );

      const patternSharedVariable = sharedVariablePattern(
        sharedVariableName,
        currentValue,
      );

      updatedContent = updatedContent.replaceAll(
        patternSharedVariable,
        (match) => {
          return match.replace(currentValue, newValue);
        },
      );
    } else {
      logger.debug(
        { depName, currentValue, newValue },
        'Updating version for sbt dependency',
      );

      const pattern = regEx(
        `"${RegExp.escape(groupId)}"\\s*(%|%%|%%%)\\s*"${RegExp.escape(artifactId)}"\\s*%\\s*"${RegExp.escape(currentValue)}"`,
        'g',
      );

      updatedContent = updatedContent.replaceAll(pattern, (match) => {
        return match.replace(currentValue, newValue);
      });
    }
  }

  // Update the dependency/artifact groupId/artifactId in case of replacement
  if (upgrade.updateType === 'replacement' && newName) {
    logger.debug(
      { depName, newName, currentValue, newValue },
      'Applying replacement update for sbt dependency',
    );

    const [newGroupId, newArtifactId] = newName.split(':', 2);

    const pattern = regEx(
      `"${RegExp.escape(groupId)}"\\s*(%|%%|%%%)\\s*"${RegExp.escape(artifactId)}"`,
      'g',
    );

    updatedContent = updatedContent.replaceAll(pattern, (match) => {
      return match
        .replace(groupId, newGroupId)
        .replace(artifactId, newArtifactId);
    });
  }

  return updatedContent;
}
