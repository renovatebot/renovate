import { isNonEmptyArray, isNonEmptyString, isNumber } from '@sindresorhus/is';
import { dequal } from 'dequal';
import upath from 'upath';
import type { RenovateConfig } from '../../../config/types.ts';
import { BazelDatasource } from '../../../modules/datasource/bazel/index.ts';
import { extractPackageFile } from '../../../modules/manager/index.ts';
import type {
  DirectDependencyChange,
  PackageFile,
} from '../../../modules/manager/types.ts';
import { trimTrailingSlash } from '../../../util/url.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../types.ts';
import { applyAdditionalUpdates } from '../../types.ts';
import { fetchExactUpdate } from '../process/fetch.ts';
import { doAutoReplace } from '../update/branch/auto-replace.ts';
import {
  hasValidSchedule,
  hasValidTimezone,
  isScheduledNow,
} from '../update/branch/schedule.ts';
import { computeInternalChecksStatus } from '../update/branch/status-checks.ts';
import { flattenUpdates } from './flatten.ts';

function isBazelVersionUpdate(upgrade: BranchUpgradeConfig): boolean {
  const isVersionUpdate =
    upgrade.updateType === 'major' ||
    upgrade.updateType === 'minor' ||
    upgrade.updateType === 'patch';
  return (
    upgrade.manager === 'bazel-module' &&
    upgrade.depType === 'bazel_dep' &&
    upgrade.datasource === BazelDatasource.id &&
    isVersionUpdate &&
    isNonEmptyString(upgrade.currentValue) &&
    isNonEmptyString(upgrade.newValue) &&
    upgrade.newValue === upgrade.newVersion &&
    !upgrade.newName &&
    !upgrade.newDigest &&
    !upgrade.isLockfileOnly &&
    !upgrade.isLockfileUpdate &&
    !upgrade.isVulnerabilityAlert
  );
}

async function allowsAdditionalUpdate(
  branch: BranchConfig,
  upgrade: BranchUpgradeConfig,
): Promise<boolean> {
  const prCreationMatches =
    upgrade.prCreation === 'immediate' ||
    upgrade.prCreation === branch.prCreation;
  const requiresGroup =
    isNumber(upgrade.minimumGroupSize) && upgrade.minimumGroupSize > 1;
  const validSchedule =
    !upgrade.schedule || hasValidSchedule(upgrade.schedule)[0];
  const validTimezone =
    !upgrade.timezone || hasValidTimezone(upgrade.timezone)[0];
  const autoApproveAllowed = !branch.autoApprove || upgrade.autoApprove;
  const testsAllowed = !branch.ignoreTests || upgrade.ignoreTests;
  if (
    upgrade.baseBranch !== branch.baseBranch ||
    upgrade.pendingChecks ||
    upgrade.dependencyDashboardApproval ||
    upgrade.prCreation === 'approval' ||
    !prCreationMatches ||
    // Group policy depends on which upgrades share this dependency's branch.
    upgrade.groupName ||
    requiresGroup ||
    upgrade.skipArtifactsUpdate ||
    !validSchedule ||
    !validTimezone ||
    !isScheduledNow(upgrade) ||
    !autoApproveAllowed ||
    !testsAllowed
  ) {
    return false;
  }
  if (branch.automerge) {
    const compatibleAutomerge =
      upgrade.automerge &&
      upgrade.automergeType === branch.automergeType &&
      upgrade.platformAutomerge === branch.platformAutomerge &&
      upgrade.timezone === branch.timezone &&
      dequal(upgrade.automergeSchedule, branch.automergeSchedule);
    if (!compatibleAutomerge) {
      return false;
    }
  }
  const checks = await computeInternalChecksStatus({
    ...branch,
    upgrades: [upgrade],
  });
  return (
    checks?.stabilityStatus !== 'yellow' &&
    checks?.confidenceStatus !== 'yellow'
  );
}

async function updateBazelDirectDependencies(
  config: RenovateConfig,
  branch: BranchConfig,
  file: PackageFile,
  content: string,
  changes: DirectDependencyChange[],
): Promise<string | null> {
  // flattenUpdates uses these indexes when it produces the replacement upgrades.
  const deps: PackageFile['deps'] = file.deps.map((dep) => ({
    ...dep,
    updates: [],
  }));
  const registryUrls = isNonEmptyArray(file.registryUrls)
    ? file.registryUrls
    : [BazelDatasource.bazelCentralRepoUrl];
  const requested = new Map<number, DirectDependencyChange>();
  for (const change of changes) {
    const indices = file.deps.flatMap((dep, index) =>
      dep.depType === 'bazel_dep' && dep.depName === change.depName
        ? [index]
        : [],
    );
    const [index] = indices;
    const original = file.deps[index];
    const alreadyPlanned = branch.upgrades.some(
      (upgrade) =>
        upgrade.depIndex === index || upgrade.depName === change.depName,
    );
    if (
      indices.length !== 1 ||
      requested.has(index) ||
      original.currentValue !== change.currentValue ||
      original.datasource !== BazelDatasource.id ||
      alreadyPlanned ||
      !('registryUrl' in original)
    ) {
      return null;
    }
    const dependency = await fetchExactUpdate(
      config,
      'bazel-module',
      file,
      original,
      change.newValue,
    );
    const effectiveDatasource =
      dependency.effectiveDatasource ?? dependency.datasource;
    if (
      dependency.skipReason ||
      dependency.lookupFailed ||
      dependency.updates?.length !== 1 ||
      effectiveDatasource !== BazelDatasource.id ||
      dependency.registryUrl !== original.registryUrl ||
      !registryUrls.some(
        (url) => trimTrailingSlash(url) === dependency.registryUrl,
      )
    ) {
      return null;
    }
    deps[index] = dependency;
    requested.set(index, change);
  }
  const updates = (
    await flattenUpdates(config, {
      'bazel-module': [{ ...file, deps }],
    })
  ).filter((update) => !update.isLockFileMaintenance);
  if (updates.length !== changes.length) {
    return null;
  }
  const before = await extractPackageFile(
    'bazel-module',
    content,
    file.packageFile,
    branch,
  );
  if (!before) {
    return null;
  }
  const expected = before.deps.slice();
  for (const upgrade of updates) {
    const index = upgrade.depIndex!;
    const change = requested.get(index);
    const original = before.deps[index];
    if (
      !change ||
      !isBazelVersionUpdate(upgrade) ||
      upgrade.autoReplaceStringTemplate ||
      upgrade.packageFile !== file.packageFile ||
      upgrade.depName !== change.depName ||
      upgrade.packageName !== change.depName ||
      upgrade.currentValue !== change.currentValue ||
      upgrade.newValue !== change.newValue ||
      original?.depType !== 'bazel_dep' ||
      original.depName !== change.depName ||
      original.currentValue !== change.currentValue
    ) {
      return null;
    }
    if (!(await allowsAdditionalUpdate(branch, upgrade))) {
      return null;
    }
    expected[index] = { ...original, currentValue: change.newValue };
    requested.delete(index);
  }
  let repaired = content;
  for (const upgrade of updates) {
    const replacement = await doAutoReplace(upgrade, repaired, false);
    if (!replacement || replacement === repaired) {
      return null;
    }
    repaired = replacement;
  }
  const after = await extractPackageFile(
    'bazel-module',
    repaired,
    file.packageFile,
    branch,
  );
  return dequal(after?.deps, expected) ? repaired : null;
}

export function bindBazelDirectDependencyUpdates(
  config: RenovateConfig,
  branch: BranchConfig,
  packageFiles: PackageFile[] | undefined,
): void {
  const packageFile = branch.packageFile;
  if (!packageFile || upath.basename(packageFile) !== 'MODULE.bazel') {
    return;
  }
  const matchesPackageFile = branch.upgrades.every(
    (upgrade) =>
      upgrade.packageFile === packageFile && isBazelVersionUpdate(upgrade),
  );
  if (!matchesPackageFile) {
    return;
  }
  const file = packageFiles?.find((entry) => entry.packageFile === packageFile);
  if (file) {
    branch[applyAdditionalUpdates] = (content, changes) =>
      updateBazelDirectDependencies(config, branch, file, content, changes);
  }
}
