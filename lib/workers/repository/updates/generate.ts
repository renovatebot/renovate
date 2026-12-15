import { isArray, isNonEmptyString, isString } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import { markdownTable } from 'markdown-table';
import semver from 'semver';
import { mergeChildConfig } from '../../../config/index.ts';
import { CONFIG_SECRETS_EXPOSED } from '../../../constants/error-messages.ts';
import { logger } from '../../../logger/index.ts';
import type { SharedConstraints } from '../../../modules/manager/types.ts';
import * as allVersioning from '../../../modules/versioning/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { isConstraintName } from '../../../util/exec/types.ts';
import { newlineRegex, regEx } from '../../../util/regex.ts';
import { sanitize } from '../../../util/sanitize.ts';
import { safeStringify } from '../../../util/stringify.ts';
import * as template from '../../../util/template/index.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import { uniq } from '../../../util/uniq.ts';
import { withoutUrlCredentials } from '../../../util/url.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../types.ts';
import {
  getSharedConstraints,
  updateSharedConstraints,
} from '../extract/shared-constraints.ts';
import { CommitMessage } from '../model/commit-message.ts';
import { classifyRelease } from '../process/lookup/update-type.ts';

function prettifyVersion(version: string): string {
  if (regEx(/^\d/).test(version)) {
    return `v${version}`;
  }

  return version;
}

function isTypesGroup(branchUpgrades: BranchUpgradeConfig[]): boolean {
  return (
    branchUpgrades.some(({ depName }) => depName?.startsWith('@types/')) &&
    new Set(
      branchUpgrades.map(({ depName }) =>
        depName?.replace(regEx(/^@types\//), ''),
      ),
    ).size === 1
  );
}

function sortTypesGroup(upgrades: BranchUpgradeConfig[]): void {
  function isTypesUpgrade({ depName }: BranchUpgradeConfig): boolean {
    return !!depName?.startsWith('@types/');
  }
  const regularUpgrades = upgrades.filter(
    (upgrade) => !isTypesUpgrade(upgrade),
  );
  const typesUpgrades = upgrades.filter(isTypesUpgrade);
  upgrades.splice(0, upgrades.length);
  upgrades.push(...regularUpgrades, ...typesUpgrades);
}

function getTableValues(upgrade: BranchUpgradeConfig): string[] | null {
  if (!upgrade.commitBodyTable) {
    return null;
  }
  const { datasource, packageName, depName, currentVersion, newVersion } =
    upgrade;
  if (datasource && packageName && currentVersion && newVersion) {
    return [datasource, packageName, currentVersion, newVersion];
  }
  logger.trace(
    {
      datasource,
      packageName,
      depName,
      currentVersion,
      newVersion,
    },
    'Cannot determine table values',
  );
  return null;
}

function compileCommitMessage(upgrade: BranchUpgradeConfig): string {
  if (upgrade.semanticCommits === 'enabled' && !upgrade.commitMessagePrefix) {
    logger.trace('Upgrade has semantic commits enabled');
    let semanticPrefix = upgrade.semanticCommitType;
    if (upgrade.semanticCommitScope) {
      semanticPrefix += `(${template.compile(
        upgrade.semanticCommitScope,
        upgrade,
      )})`;
    }
    upgrade.commitMessagePrefix = CommitMessage.formatPrefix(semanticPrefix!);
    upgrade.toLowerCase =
      regEx(/[A-Z]/).exec(upgrade.semanticCommitType!) === null &&
      !upgrade.semanticCommitType!.startsWith(':');
  }

  // Compile a few times in case there are nested templates
  upgrade.commitMessage = template.compile(
    upgrade.commitMessage ?? '',
    upgrade,
  );
  upgrade.commitMessage = template.compile(upgrade.commitMessage, upgrade);
  upgrade.commitMessage = withoutUrlCredentials(
    template.compile(upgrade.commitMessage, upgrade),
  );
  // istanbul ignore if
  if (upgrade.commitMessage !== sanitize(upgrade.commitMessage)) {
    logger.debug(
      { branchName: upgrade.branchName },
      'Secrets exposed in commit message',
    );
    throw new Error(CONFIG_SECRETS_EXPOSED);
  }
  upgrade.commitMessage = upgrade.commitMessage.trim(); // Trim exterior whitespace
  upgrade.commitMessage = upgrade.commitMessage.replace(regEx(/\s+/g), ' '); // Trim extra whitespace inside string
  upgrade.commitMessage = upgrade.commitMessage.replace(
    regEx(/to vv(?<digit>\d)/),
    'to v$<digit>',
  );
  if (upgrade.toLowerCase && upgrade.commitMessageLowerCase !== 'never') {
    // We only need to lowercase the first line
    const splitMessage = upgrade.commitMessage.split(newlineRegex);
    splitMessage[0] = splitMessage[0].toLowerCase();
    upgrade.commitMessage = splitMessage.join('\n');
  }

  logger.trace(`commitMessage: ${JSON.stringify(upgrade.commitMessage)}`);
  return upgrade.commitMessage;
}

function compilePrTitle(
  upgrade: BranchUpgradeConfig,
  commitMessage: string,
): void {
  if (upgrade.prTitle) {
    upgrade.prTitle = template.compile(upgrade.prTitle, upgrade);
    upgrade.prTitle = template.compile(upgrade.prTitle, upgrade);
    upgrade.prTitle = withoutUrlCredentials(
      template
        .compile(upgrade.prTitle, upgrade)
        .trim()
        .replace(regEx(/\s+/g), ' '),
    );
    // istanbul ignore if
    if (upgrade.prTitle !== sanitize(upgrade.prTitle)) {
      logger.debug(
        { branchName: upgrade.branchName },
        'Secrets were exposed in PR title',
      );
      throw new Error(CONFIG_SECRETS_EXPOSED);
    }
    if (upgrade.toLowerCase && upgrade.commitMessageLowerCase !== 'never') {
      upgrade.prTitle = upgrade.prTitle.toLowerCase();
    }
  } else {
    [upgrade.prTitle] = commitMessage.split(newlineRegex);
  }
  if (!upgrade.prTitleStrict) {
    upgrade.prTitle += upgrade.hasBaseBranches ? ' ({{baseBranch}})' : '';
    if (upgrade.isGroup) {
      const hasVersionInTitle = !!semver.coerce(
        template.compile(upgrade.commitMessageExtra ?? '', upgrade),
      );
      if (!hasVersionInTitle) {
        upgrade.prTitle +=
          upgrade.updateType === 'major' && upgrade.separateMajorMinor
            ? ' (major)'
            : '';
        upgrade.prTitle +=
          upgrade.updateType === 'minor' && upgrade.separateMinorPatch
            ? ' (minor)'
            : '';
        upgrade.prTitle +=
          upgrade.updateType === 'patch' && upgrade.separateMinorPatch
            ? ' (patch)'
            : '';
      }
    }
  }
  // Compile again to allow for nested templates
  upgrade.prTitle = withoutUrlCredentials(
    template.compile(upgrade.prTitle, upgrade),
  );
  logger.trace(`prTitle: ${JSON.stringify(upgrade.prTitle)}`);
}

function getMinimumGroupSize(upgrades: BranchUpgradeConfig[]): number {
  let minimumGroupSize = 1;
  const groupSizes = new Set<number>();

  for (const upg of upgrades) {
    if (upg.minimumGroupSize) {
      groupSizes.add(upg.minimumGroupSize);
      if (minimumGroupSize < upg.minimumGroupSize) {
        minimumGroupSize = upg.minimumGroupSize;
      }
    }
  }

  if (groupSizes.size > 1) {
    logger.debug(
      'Multiple minimumGroupSize values found for this branch, using highest.',
    );
  }

  return minimumGroupSize;
}

function appendCommitBodyTable(config: BranchConfig): void {
  const tableRows = config.upgrades
    .map(getTableValues)
    .filter((x): x is string[] => isArray(x, isString));

  if (tableRows.length) {
    const table: string[][] = [];
    table.push(['datasource', 'package', 'from', 'to']);

    const seenRows = new Set<string>();

    for (const row of tableRows) {
      const key = safeStringify(row);
      if (seenRows.has(key)) {
        continue;
      }
      seenRows.add(key);
      table.push(row);
    }
    config.commitMessage += `\n\n${withoutUrlCredentials(markdownTable(table))}\n`;
  }
}

function updateRisk(
  updateType: BranchUpgradeConfig['updateType'],
): number | undefined {
  switch (updateType) {
    case 'pin':
    case 'pinDigest':
    case 'digest':
      return 0;
    case 'patch':
      return 1;
    case 'minor':
      return 2;
    case 'major':
      return 3;
    default:
      return undefined;
  }
}

// Sorted by priority, from low to high
const semanticCommitTypeByPriority = ['chore', 'ci', 'build', 'fix', 'feat'];

function combineSemanticCommits(config: BranchConfig): void {
  // Enable `semanticCommits` if one of the branches has it enabled
  if (
    config.upgrades.some((upgrade) => upgrade.semanticCommits === 'enabled')
  ) {
    config.semanticCommits = 'enabled';
    // Calculate the highest priority `semanticCommitType`
    let highestIndex = -1;
    for (const upgrade of config.upgrades) {
      if (upgrade.semanticCommits === 'enabled' && upgrade.semanticCommitType) {
        const priorityIndex = semanticCommitTypeByPriority.indexOf(
          upgrade.semanticCommitType,
        );

        if (priorityIndex > highestIndex) {
          highestIndex = priorityIndex;
        }
      }
    }

    if (highestIndex > -1) {
      config.semanticCommitType = semanticCommitTypeByPriority[highestIndex];
    }
  }
}

export function refreshBranchConfig(
  config: BranchConfig,
  previousTargets: ReadonlyMap<
    BranchUpgradeConfig,
    Pick<
      BranchUpgradeConfig,
      'newValue' | 'newVersion' | 'updateType' | 'isBreaking' | 'automerge'
    >
  >,
): void {
  const upgradesRemoved = previousTargets.size !== config.upgrades.length;
  let changed = upgradesRemoved;
  for (const upgrade of config.upgrades) {
    const previous = previousTargets.get(upgrade);
    if (
      previous?.newValue === upgrade.newValue &&
      previous?.newVersion === upgrade.newVersion
    ) {
      continue;
    }
    changed = true;
    const versioningApi = allVersioning.get(upgrade.versioning);
    const { currentVersion, newVersion } = upgrade;
    let unclassified = true;
    if (newVersion && versioningApi.isVersion(newVersion)) {
      upgrade.newMajor = versioningApi.getMajor(newVersion)!;
      upgrade.newMinor = versioningApi.getMinor(newVersion)!;
      upgrade.newPatch = versioningApi.getPatch(newVersion)!;
      if (currentVersion && versioningApi.isVersion(currentVersion)) {
        unclassified = false;
        if (versioningApi.equals(currentVersion, newVersion)) {
          upgrade.updateType = 'pin';
        } else if (versioningApi.isGreaterThan(currentVersion, newVersion)) {
          upgrade.updateType = 'rollback';
        } else {
          upgrade.updateType = classifyRelease(
            versioningApi,
            currentVersion,
            newVersion,
          );
        }
        upgrade.isBreaking = versioningApi.isBreaking
          ? versioningApi.isBreaking(currentVersion, newVersion)
          : upgrade.updateType === 'major';
      }
    }
    const previousRisk = updateRisk(previous?.updateType);
    const reconciledRisk = updateRisk(upgrade.updateType);
    const becameBreaking = upgrade.isBreaking && !previous?.isBreaking;
    // without valid current and new versions, updateType is still lookup's and does not describe the new target
    if (
      unclassified ||
      previousRisk === undefined ||
      reconciledRisk === undefined ||
      reconciledRisk > previousRisk ||
      becameBreaking
    ) {
      upgrade.automerge = false;
    }
    if (upgrade.isLockfileUpdate) {
      upgrade.displayTo = upgrade.newVersion;
    } else if (
      !upgrade.isDigest &&
      !upgrade.isPinDigest &&
      !upgrade.isLockFileMaintenance
    ) {
      upgrade.displayTo = upgrade.newValue;
    }
    upgrade.isMajor = upgrade.updateType === 'major';
    upgrade.isMinor = upgrade.updateType === 'minor';
    upgrade.isPatch = upgrade.updateType === 'patch';
    upgrade.isPin = upgrade.updateType === 'pin';
    upgrade.prettyNewVersion = upgrade.newVersion
      ? prettifyVersion(upgrade.newVersion)
      : undefined;
    upgrade.prettyNewMajor =
      upgrade.newMajor === undefined ? undefined : `v${upgrade.newMajor}`;
  }
  // Includes upgrades removed as no-ops, whose artifacts may still carry an alignment.
  const automergeDisabled = [...previousTargets].some(
    ([upgrade, previous]) => previous.automerge && !upgrade.automerge,
  );
  if (changed || automergeDisabled) {
    config.automerge =
      Boolean(config.automerge) &&
      !automergeDisabled &&
      config.upgrades.every((upgrade) => upgrade.automerge);
  }
  if (!changed) {
    return;
  }

  if (upgradesRemoved) {
    // generateBranchConfig combines these from all upgrades, including the removed ones
    config.labels = uniq(
      config.upgrades.flatMap((upgrade) => coerceArray(upgrade.labels)),
    );
    config.addLabels = uniq(
      config.upgrades.flatMap((upgrade) => coerceArray(upgrade.addLabels)),
    );
    config.additionalReviewers = uniq(
      config.upgrades
        .flatMap((upgrade) => coerceArray(upgrade.additionalReviewers))
        .filter(isNonEmptyString),
    );
    config.minimumGroupSize = getMinimumGroupSize(config.upgrades);
    combineSemanticCommits(config);
    let releaseTimestamp: Timestamp | undefined;
    for (const upgrade of config.upgrades) {
      if (!upgrade.releaseTimestamp) {
        continue;
      }
      if (
        !releaseTimestamp ||
        DateTime.fromISO(upgrade.releaseTimestamp) >
          DateTime.fromISO(releaseTimestamp)
      ) {
        releaseTimestamp = upgrade.releaseTimestamp;
      }
    }
    config.releaseTimestamp = releaseTimestamp;
  }

  const [firstUpgrade] = config.upgrades;
  Object.assign(config, {
    depName: firstUpgrade.depName,
    packageName: firstUpgrade.packageName,
    currentValue: firstUpgrade.currentValue,
    currentVersion: firstUpgrade.currentVersion,
    newValue: firstUpgrade.newValue,
    newVersion: firstUpgrade.newVersion,
    newDigest: firstUpgrade.newDigest,
    newDigestShort: firstUpgrade.newDigestShort,
    newMajor: firstUpgrade.newMajor,
    newMinor: firstUpgrade.newMinor,
    newPatch: firstUpgrade.newPatch,
    prettyNewVersion: firstUpgrade.prettyNewVersion,
    prettyNewMajor: firstUpgrade.prettyNewMajor,
    displayFrom: firstUpgrade.displayFrom,
    displayTo: firstUpgrade.displayTo,
    updateType: config.upgrades.some(
      (upgrade) => upgrade.updateType === 'major',
    )
      ? 'major'
      : firstUpgrade.updateType,
    isBreaking: config.upgrades.some((upgrade) => upgrade.isBreaking),
    commitMessage: firstUpgrade.commitMessage,
    commitMessagePrefix: firstUpgrade.commitMessagePrefix,
    commitMessageAction: firstUpgrade.commitMessageAction,
    commitMessageTopic: firstUpgrade.commitMessageTopic,
    commitMessageExtra: firstUpgrade.commitMessageExtra,
    prTitle: firstUpgrade.prTitle,
  } satisfies Partial<BranchConfig>);
  config.isMajor = config.updateType === 'major';
  config.isMinor = config.updateType === 'minor';
  config.isPatch = config.updateType === 'patch';
  config.isPin = config.updateType === 'pin';

  const versions = new Set(
    config.upgrades.map((upgrade) => upgrade.newVersion),
  );
  const values = new Set(config.upgrades.map((upgrade) => upgrade.newValue));
  const extras = new Set(
    config.upgrades.map((upgrade) =>
      template.compile(upgrade.commitMessageExtra ?? '', upgrade),
    ),
  );
  if (
    versions.size > 1 &&
    values.size > 1 &&
    extras.size > 1 &&
    !isTypesGroup(config.upgrades)
  ) {
    delete config.commitMessageExtra;
  }

  const commitMessage = compileCommitMessage(config);
  compilePrTitle(config, commitMessage);
  appendCommitBodyTable(config);
}

export function generateBranchConfig(
  upgrades: BranchUpgradeConfig[],
  sharedConstraints: SharedConstraints[] = [],
): BranchConfig {
  let branchUpgrades = upgrades;
  if (!branchUpgrades.every((upgrade) => upgrade.pendingChecks)) {
    // If the branch isn't pending, then remove any upgrades within which *are*
    logger.debug(
      { branch: branchUpgrades[0].branchName },
      'Branch is not pending, removing pending upgrades',
    );
    branchUpgrades = branchUpgrades.filter((upgrade) => !upgrade.pendingChecks);
  }
  logger.trace({ config: branchUpgrades }, 'generateBranchConfig');
  let config: BranchConfig = {
    upgrades: [],
  } as any;
  const hasGroupName = branchUpgrades[0].groupName !== null;
  logger.trace(`hasGroupName: ${hasGroupName}`);
  // Use group settings only if multiple upgrades or lazy grouping is disabled
  const depNames: string[] = [];
  const newValue: string[] = [];
  const toVersions: string[] = [];
  const toValues = new Set<string>();
  const depTypes = new Set<string>();
  for (const upg of branchUpgrades) {
    upg.recreateClosed = upg.recreateWhen === 'always';

    if (upg.currentDigest) {
      upg.currentDigestShort =
        upg.currentDigestShort ??
        upg.currentDigest.replace('sha256:', '').substring(0, 7);
    }
    if (upg.newDigest) {
      upg.newDigestShort =
        upg.newDigestShort ??
        upg.newDigest.replace('sha256:', '').substring(0, 7);
    }
    if (upg.isDigest || upg.isPinDigest) {
      upg.displayFrom = upg.currentDigestShort;
      upg.displayTo = upg.newDigestShort;
    } else if (upg.isLockfileUpdate) {
      upg.displayFrom = upg.currentVersion;
      upg.displayTo = upg.newVersion;
    } else if (!upg.isLockFileMaintenance) {
      upg.displayFrom = upg.currentValue;
      upg.displayTo = upg.newValue;
    }

    if (upg.isLockFileMaintenance) {
      upg.recreateClosed = upg.recreateWhen !== 'never';
    }
    upg.displayFrom ??= '';
    upg.displayTo ??= '';
    if (!depNames.includes(upg.depName!)) {
      depNames.push(upg.depName!);
    }
    if (!toVersions.includes(upg.newVersion!)) {
      toVersions.push(upg.newVersion!);
    }
    toValues.add(upg.newValue!);
    if (upg.depType) {
      depTypes.add(upg.depType);
    }
    // prettify newVersion and newMajor for printing
    if (upg.newVersion) {
      upg.prettyNewVersion = prettifyVersion(upg.newVersion);
    }
    if (upg.newMajor) {
      upg.prettyNewMajor = `v${upg.newMajor}`;
    }
    if (upg.commitMessageExtra) {
      const extra = template.compile(upg.commitMessageExtra, upg);
      if (!newValue.includes(extra)) {
        newValue.push(extra);
      }
    }
  }
  const hasMultipleValuesWithoutVersion = !toVersions[0] && newValue.length > 1;
  const groupEligible =
    depNames.length > 1 ||
    toVersions.length > 1 ||
    hasMultipleValuesWithoutVersion;

  const typesGroup =
    depNames.length > 1 && !hasGroupName && isTypesGroup(branchUpgrades);
  logger.trace(`groupEligible: ${groupEligible}`);
  const singleUpdateGroup =
    hasGroupName && !groupEligible && !branchUpgrades[0].sharedVariableName;
  logger.trace(`singleUpdateGroup: ${singleUpdateGroup}`);
  const groupSingleUpdate =
    singleUpdateGroup && branchUpgrades[0].groupSingleUpdates === true;
  const isGroupUsable = groupEligible || groupSingleUpdate;
  const useGroupSettings = hasGroupName && isGroupUsable;
  logger.trace(`useGroupSettings: ${useGroupSettings}`);
  let releaseTimestamp: Timestamp;

  if (depTypes.size) {
    config.depTypes = Array.from(depTypes).sort();
  }

  for (const branchUpgrade of branchUpgrades) {
    let upgrade: BranchUpgradeConfig = { ...branchUpgrade };

    upgrade.depTypes = config.depTypes;

    // needs to be done for each upgrade, as we reorder them below
    if (newValue.length > 1 && !groupEligible) {
      upgrade.commitMessageExtra = 'to v{{{newVersion}}}';
    }

    const pendingVersionsLength = upgrade.pendingVersions?.length;
    if (pendingVersionsLength) {
      upgrade.displayPending = `\`${upgrade.pendingVersions!.at(-1)!}\``;
      if (pendingVersionsLength > 1) {
        upgrade.displayPending += ` (+${pendingVersionsLength - 1})`;
      }
    } else {
      upgrade.displayPending = '';
    }
    upgrade.prettyDepType =
      upgrade.prettyDepType ?? upgrade.depType ?? 'dependency';
    if (useGroupSettings) {
      // Now overwrite original config with group config
      upgrade = mergeChildConfig(upgrade, upgrade.group);
      upgrade.isGroup = true;
      if (singleUpdateGroup) {
        // Single update using group name instead of dependency name,
        // so remove version from commit message.
        delete upgrade.commitMessageExtra;
        upgrade.recreateClosed = upgrade.recreateWhen !== 'never';
      }
    } else {
      delete upgrade.groupName;
    }
    // Delete group config regardless of whether it was applied
    delete upgrade.group;

    const isDigestUpgrade =
      upgrade.isDigest === true || upgrade.isPinDigest === true;
    if (
      toVersions.length > 1 &&
      toValues.size > 1 &&
      newValue.length > 1 &&
      !typesGroup
    ) {
      logger.trace({ toVersions });
      logger.trace({ toValues });
      delete upgrade.commitMessageExtra;
      upgrade.recreateClosed = upgrade.recreateWhen !== 'never';
    } else if (newValue.length > 1 && isDigestUpgrade) {
      logger.trace({ newValue });
      delete upgrade.commitMessageExtra;
      upgrade.recreateClosed = upgrade.recreateWhen !== 'never';
    } else if (semver.valid(toVersions[0])) {
      upgrade.isRange = false;
    }
    config.upgrades.push(upgrade);
    if (upgrade.releaseTimestamp) {
      if (releaseTimestamp!) {
        const existingStamp = DateTime.fromISO(releaseTimestamp);
        const upgradeStamp = DateTime.fromISO(upgrade.releaseTimestamp);
        if (upgradeStamp > existingStamp) {
          releaseTimestamp = upgrade.releaseTimestamp;
        }
      } else {
        releaseTimestamp = upgrade.releaseTimestamp;
      }
    }
  }

  if (typesGroup) {
    if (config.upgrades[0].depName?.startsWith('@types/')) {
      logger.debug('Found @types - reversing upgrades to use depName in PR');
      sortTypesGroup(config.upgrades);
      config.upgrades[0].recreateClosed = false;
      config.hasTypes = true;
    }
  } else {
    config.upgrades.sort((a, b) => {
      if (a.fileReplacePosition && b.fileReplacePosition) {
        // This is because we need to replace from the bottom of the file up
        return a.fileReplacePosition > b.fileReplacePosition ? -1 : 1;
      }

      // make sure that ordering is consistent :
      // items without position will be first in the list.
      if (a.fileReplacePosition) {
        return 1;
      }
      if (b.fileReplacePosition) {
        return -1;
      }

      if (a.depName! < b.depName!) {
        return -1;
      }
      if (a.depName! > b.depName!) {
        return 1;
      }
      return 0;
    });
  }
  // Now assign first upgrade's config as branch config
  config = {
    ...config,
    ...config.upgrades[0],
    releaseTimestamp: releaseTimestamp!,
  }; // TODO: fixme (#9666)

  combineSemanticCommits(config);

  // Use templates to generate strings
  const commitMessage = compileCommitMessage(config);
  compilePrTitle(config, commitMessage);

  config.dependencyDashboardApproval = config.upgrades.some(
    (upgrade) => upgrade.dependencyDashboardApproval,
  );
  config.dependencyDashboardPrApproval = config.upgrades.some(
    (upgrade) => upgrade.prCreation === 'approval',
  );
  config.prBodyColumns = [
    ...new Set(
      config.upgrades.reduce(
        (existing: string[], upgrade) =>
          existing.concat(upgrade.prBodyColumns!),
        [],
      ),
    ),
  ].filter(isNonEmptyString);
  // combine excludeCommitPaths for multiple manager experience
  const hasExcludeCommitPaths = config.upgrades.some(
    (u) => u.excludeCommitPaths && u.excludeCommitPaths.length > 0,
  );
  if (hasExcludeCommitPaths) {
    config.excludeCommitPaths = Object.keys(
      config.upgrades.reduce((acc: Record<string, boolean>, upgrade) => {
        if (upgrade.excludeCommitPaths) {
          upgrade.excludeCommitPaths.forEach((p) => {
            acc[p] = true;
          });
        }

        return acc;
      }, {}),
    );
  }

  config.automerge = config.upgrades.every((upgrade) => upgrade.automerge);
  // combine all labels
  config.labels = [
    ...new Set(
      config.upgrades
        .map((upgrade) => coerceArray(upgrade.labels))
        .reduce((a, b) => a.concat(b), []),
    ),
  ];
  config.addLabels = [
    ...new Set(
      config.upgrades
        .map((upgrade) => coerceArray(upgrade.addLabels))
        .reduce((a, b) => a.concat(b), []),
    ),
  ];

  if (config.upgrades.some((upgrade) => upgrade.updateType === 'major')) {
    config.updateType = 'major';
  }

  config.isBreaking = config.upgrades.some((upgrade) => upgrade.isBreaking);

  // explicit set `isLockFileMaintenance` for the branch for groups
  if (config.upgrades.some((upgrade) => upgrade.isLockFileMaintenance)) {
    config.isLockFileMaintenance = true;
    // istanbul ignore if: should never happen
    if (config.upgrades.some((upgrade) => !upgrade.isLockFileMaintenance)) {
      logger.warn(
        'Grouping lockfile maintenance with other update types is not supported',
      );
    }
  }

  // a branch which updates a tool constraint should use its new value, i.e. when installing tools for `postUpgradeTasks` or artifact updates
  const constraintUpdates = config.upgrades.flatMap(
    ({ manager, depType, depName, currentValue, newValue }) =>
      manager === 'renovate-config' &&
      depType === 'tool-constraint' &&
      isConstraintName(depName) &&
      newValue
        ? [{ depName, currentValue, newValue }]
        : [],
  );
  for (const upgrade of config.upgrades) {
    for (const { depName, currentValue, newValue } of constraintUpdates) {
      // only replace the constraint being updated, not a different value which may have been configured i.e. via `packageRules`
      if (upgrade.constraints?.[depName] === currentValue) {
        upgrade.constraints = { ...upgrade.constraints, [depName]: newValue };
      }
    }
  }

  // a branch which updates a shared constraint, like the version in a `rust-toolchain.toml` file, uses its new value
  const branchSharedConstraints = updateSharedConstraints(
    sharedConstraints,
    config.upgrades,
  );
  config.constraints = {};
  config.extractedConstraints = {};
  config.sharedConstraints = {};
  for (const upgrade of config.upgrades) {
    if (upgrade.constraints) {
      config.constraints = { ...config.constraints, ...upgrade.constraints };
    }
    // the constraints which other managers share for the directory of the package file, also on the upgrade, which the branch worker reads on its own
    const shared = getSharedConstraints(
      branchSharedConstraints,
      upgrade.manager,
      upgrade.packageFile ?? '',
    );
    if (Object.keys(shared).length) {
      upgrade.sharedConstraints = shared;
      config.sharedConstraints = { ...config.sharedConstraints, ...shared };
    }
    config.extractedConstraints = {
      ...config.extractedConstraints,
      ...upgrade.extractedConstraints,
    };
  }

  config.minimumGroupSize = getMinimumGroupSize(config.upgrades);
  // Set skipInstalls to false if any upgrade in the branch has it false
  config.skipInstalls = config.upgrades.every(
    (upgrade) => upgrade.skipInstalls !== false,
  );

  // Artifact updating will only be skipped if every upgrade wants to skip it.
  config.skipArtifactsUpdate = config.upgrades.every(
    (upgrade) => upgrade.skipArtifactsUpdate,
  );
  if (
    !config.skipArtifactsUpdate &&
    config.upgrades.some((upgrade) => upgrade.skipArtifactsUpdate)
  ) {
    logger.debug(
      {
        upgrades: config.upgrades.map((upgrade) => ({
          depName: upgrade.depName,
          skipArtifactsUpdate: upgrade.skipArtifactsUpdate,
        })),
      },
      'Mixed `skipArtifactsUpdate` values in upgrades. Artifacts will be updated.',
    );
  }

  appendCommitBodyTable(config);
  const additionalReviewers = uniq(
    config.upgrades
      .map((upgrade) => upgrade.additionalReviewers)
      .flat()
      .filter(isNonEmptyString),
  );
  if (additionalReviewers.length > 0) {
    config.additionalReviewers = additionalReviewers;
  }
  return config;
}
