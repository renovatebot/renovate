import { codeBlock } from 'common-tags';
import { logger } from '~test/util.ts';
import { getConfig } from '../../../config/defaults.ts';
import type { UpdateType } from '../../../config/types.ts';
import { NpmDatasource } from '../../../modules/datasource/npm/index.ts';
import type {
  SharedConstraint,
  SharedConstraints,
} from '../../../modules/manager/types.ts';
import { coerceArray } from '../../../util/array.ts';
import { type ConstraintName, isToolName } from '../../../util/exec/types.ts';
import { getParentDir } from '../../../util/fs/index.ts';
import type { Timestamp } from '../../../util/timestamp.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../types.ts';
import { generateBranchConfig, refreshBranchConfig } from './generate.ts';

const {
  commitMessage,
  commitMessagePrefix,
  commitMessageAction,
  commitMessageTopic,
  commitMessageExtra,
} = getConfig();
let requiredDefaultOptions = {};

beforeEach(() => {
  requiredDefaultOptions = {
    commitMessage,
    commitMessagePrefix,
    commitMessageAction,
    commitMessageTopic,
    commitMessageExtra,
  };
});

function sharedConstraint(
  packageFile: string,
  values: Record<string, string | null>,
  manager = 'tools',
  depName?: string,
): SharedConstraints {
  const constraints: Partial<Record<ConstraintName, SharedConstraint>> = {};
  for (const [name, value] of Object.entries(values)) {
    if (isToolName(name)) {
      constraints[name] = { depName: depName ?? name, value };
    }
  }
  return {
    manager,
    packageFile,
    directory: getParentDir(packageFile),
    precedence: 0,
    constraints,
  };
}

describe('workers/repository/updates/generate', () => {
  describe('refreshBranchConfig()', () => {
    let config: BranchConfig;
    let previousTargets: Map<
      BranchUpgradeConfig,
      Pick<
        BranchUpgradeConfig,
        'newValue' | 'newVersion' | 'updateType' | 'isBreaking'
      >
    >;

    beforeEach(() => {
      config = generateBranchConfig([
        {
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          versioning: 'npm',
          branchName: 'renovate/vitest-4.x',
          depName: 'vitest',
          packageName: 'vitest',
          datasource: 'npm',
          currentValue: '4.1.0',
          currentVersion: '4.1.0',
          newValue: '4.2.0',
          newVersion: '4.2.0',
          newMajor: 4,
          updateType: 'minor',
          isMinor: true,
          isSingleVersion: true,
          automerge: true,
        },
      ]);
      previousTargets = new Map(
        config.upgrades.map((upgrade) => [upgrade, { ...upgrade }]),
      );
    });

    it('leaves an unchanged branch untouched', () => {
      const original = structuredClone(config);

      refreshBranchConfig(config, previousTargets);

      expect(config).toEqual(original);
    });

    it('recompiles default titles and the commit body table', () => {
      config.commitBodyTable = true;
      Object.assign(config.upgrades[0], {
        newValue: '4.1.11',
        newVersion: '4.1.11',
        commitBodyTable: true,
      });

      refreshBranchConfig(config, previousTargets);

      expect(config.upgrades[0]).toMatchObject({
        displayTo: '4.1.11',
        prettyNewVersion: 'v4.1.11',
        prettyNewMajor: 'v4',
        isMajor: false,
        isMinor: false,
        isPatch: true,
        isPin: false,
      });
      expect(config.displayTo).toBe('4.1.11');
      expect(config.prTitle).toBe('Update dependency vitest to v4.1.11');
      expect(config.commitMessage).toStartWith(
        'Update dependency vitest to v4.1.11',
      );
      expect(config.commitMessage).toContain('| npm');
      expect(config.commitMessage).toContain('4.1.11');
      expect(config.commitMessage).not.toContain('4.2.0');
      expect(config.automerge).toBeTrue();
    });

    it('drops stale branch digests when the manager clears them', () => {
      config.newDigest = 'sha512-cHJvcG9zZWQ=';
      config.newDigestShort = 'sha512-';
      config.upgrades[0].newValue = '4.1.11';
      config.upgrades[0].newVersion = '4.1.11';

      refreshBranchConfig(config, previousTargets);

      expect(config.newDigest).toBeUndefined();
      expect(config.newDigestShort).toBeUndefined();
    });

    it('refreshes pin classification without a new major', () => {
      Object.assign(config.upgrades[0], {
        newValue: '4.1.0',
        newVersion: undefined,
        newMajor: undefined,
        updateType: 'pin',
      });

      refreshBranchConfig(config, previousTargets);

      expect(config).toMatchObject({
        isMinor: false,
        isPin: true,
        updateType: 'pin',
        prettyNewVersion: undefined,
        prettyNewMajor: undefined,
        automerge: false,
      });
    });

    it.each`
      previousType   | currentVersion | newVersion   | updateType       | wasBreaking | isBreaking | automerge
      ${'major'}     | ${'4.1.0'}     | ${'5.0.0'}   | ${'major'}       | ${true}     | ${true}    | ${true}
      ${'major'}     | ${'4.0.0'}     | ${'4.1.11'}  | ${'minor'}       | ${true}     | ${false}   | ${true}
      ${'minor'}     | ${'4.1.0'}     | ${'4.1.11'}  | ${'patch'}       | ${false}    | ${false}   | ${true}
      ${'patch'}     | ${'4.1.11'}    | ${'4.1.11'}  | ${'pin'}         | ${false}    | ${false}   | ${true}
      ${'pin'}       | ${'4.1.0'}     | ${undefined} | ${'pinDigest'}   | ${false}    | ${false}   | ${false}
      ${'pinDigest'} | ${'4.1.0'}     | ${undefined} | ${'digest'}      | ${false}    | ${false}   | ${false}
      ${'digest'}    | ${'4.1.0'}     | ${'4.1.11'}  | ${'patch'}       | ${false}    | ${false}   | ${false}
      ${'patch'}     | ${'4.0.0'}     | ${'4.1.11'}  | ${'minor'}       | ${false}    | ${false}   | ${false}
      ${'minor'}     | ${'4.1.0'}     | ${'5.0.0'}   | ${'major'}       | ${false}    | ${true}    | ${false}
      ${'minor'}     | ${'0.3.1'}     | ${'0.3.2'}   | ${'patch'}       | ${false}    | ${true}    | ${false}
      ${'major'}     | ${'5.0.0'}     | ${'4.1.11'}  | ${'rollback'}    | ${true}     | ${true}    | ${false}
      ${'major'}     | ${'4.1.0'}     | ${undefined} | ${undefined}     | ${true}     | ${false}   | ${false}
      ${'major'}     | ${'4.1.0'}     | ${undefined} | ${'replacement'} | ${true}     | ${false}   | ${false}
      ${undefined}   | ${'4.1.0'}     | ${'4.1.11'}  | ${'patch'}       | ${false}    | ${false}   | ${false}
      ${'rollback'}  | ${'4.1.0'}     | ${'4.1.11'}  | ${'patch'}       | ${false}    | ${false}   | ${false}
    `(
      'compares $previousType to $updateType with breaking=$isBreaking',
      ({
        previousType,
        currentVersion,
        newVersion,
        updateType,
        wasBreaking,
        isBreaking,
        automerge,
      }) => {
        const upgrade = config.upgrades[0];
        previousTargets.set(upgrade, {
          ...upgrade,
          updateType: previousType,
          isBreaking: wasBreaking,
        });
        Object.assign(upgrade, {
          currentVersion,
          newValue: newVersion ?? '4.1.11',
          newVersion,
          updateType: newVersion ? previousType : updateType,
          isBreaking: newVersion ? wasBreaking : isBreaking,
        });

        refreshBranchConfig(config, previousTargets);

        expect(upgrade.updateType).toBe(updateType);
        expect(upgrade.isBreaking).toBe(isBreaking);
        expect(upgrade.automerge).toBe(automerge);
        expect(config.automerge).toBe(automerge);
      },
    );

    it.each`
      currentVersion | newVersion  | newMajor | newMinor | newPatch | updateType    | isBreaking
      ${'4.0.0'}     | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'minor'}    | ${false}
      ${'4.1.0'}     | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'patch'}    | ${false}
      ${'4.0.0'}     | ${'5.0.0'}  | ${5}     | ${0}     | ${0}     | ${'major'}    | ${true}
      ${'0.2.0'}     | ${'0.3.1'}  | ${0}     | ${3}     | ${1}     | ${'minor'}    | ${true}
      ${'0.3.1'}     | ${'0.3.2'}  | ${0}     | ${3}     | ${2}     | ${'patch'}    | ${true}
      ${'4.1.11'}    | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'pin'}      | ${false}
      ${'5.0.0'}     | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'rollback'} | ${true}
      ${'4.2.0'}     | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'rollback'} | ${false}
      ${'4.1.12'}    | ${'4.1.11'} | ${4}     | ${1}     | ${11}    | ${'rollback'} | ${false}
    `(
      'derives $updateType metadata from $currentVersion to $newVersion',
      ({
        currentVersion,
        newVersion,
        newMajor,
        newMinor,
        newPatch,
        updateType,
        isBreaking,
      }) => {
        const upgrade = config.upgrades[0];
        Object.assign(upgrade, {
          currentValue: `^${currentVersion}`,
          currentVersion,
          newValue: newVersion,
          newVersion,
        });

        refreshBranchConfig(config, previousTargets);

        const expected = {
          newValue: newVersion,
          newVersion,
          newMajor,
          newMinor,
          newPatch,
          updateType,
          isBreaking,
          displayTo: newVersion,
          prettyNewVersion: `v${newVersion}`,
          prettyNewMajor: `v${newMajor}`,
          isMajor: updateType === 'major',
          isMinor: updateType === 'minor',
          isPatch: updateType === 'patch',
          isPin: updateType === 'pin',
        };
        expect(upgrade).toMatchObject(expected);
        expect(config).toMatchObject(expected);
      },
    );

    it.each`
      newVersion    | updateType | isBreaking
      ${'1.10.0.0'} | ${'major'} | ${true}
      ${'1.1.1.0'}  | ${'minor'} | ${false}
    `(
      'uses pvp classification and breaking fallback for $newVersion',
      ({ newVersion, updateType, isBreaking }) => {
        Object.assign(config.upgrades[0], {
          versioning: 'pvp',
          currentVersion: '1.1.0.0',
          newValue: newVersion,
          newVersion,
        });

        refreshBranchConfig(config, previousTargets);

        expect(config).toMatchObject({ updateType, isBreaking });
      },
    );

    it.each([undefined, 'workspace:*'])(
      'keeps classification when the current version is %s',
      (currentVersion) => {
        Object.assign(config.upgrades[0], {
          currentVersion,
          newValue: '4.1.11',
          newVersion: '4.1.11',
          updateType: 'replacement',
          isBreaking: true,
        });

        refreshBranchConfig(config, previousTargets);

        expect(config).toMatchObject({
          newMajor: 4,
          newMinor: 1,
          newPatch: 11,
          updateType: 'replacement',
          isBreaking: true,
          automerge: false,
        });
      },
    );

    it('preserves target metadata for a non-version target', () => {
      Object.assign(config.upgrades[0], {
        newValue: 'workspace:*',
        newVersion: 'workspace:*',
        updateType: 'replacement',
      });

      refreshBranchConfig(config, previousTargets);

      expect(config).toMatchObject({
        newMajor: 4,
        newVersion: 'workspace:*',
        updateType: 'replacement',
        automerge: false,
      });
    });

    it('disables automerge for a changed target without a current version', () => {
      Object.assign(config.upgrades[0], {
        currentVersion: undefined,
        newValue: '4.1.11',
        newVersion: '4.1.11',
      });

      refreshBranchConfig(config, previousTargets);

      expect(config.upgrades[0]).toMatchObject({
        updateType: 'minor',
        automerge: false,
      });
      expect(config.automerge).toBeFalse();
    });

    it('disables automerge for a changed target that is not a version', () => {
      Object.assign(config.upgrades[0], {
        newValue: 'workspace:*',
        newVersion: undefined,
      });

      refreshBranchConfig(config, previousTargets);

      expect(config.upgrades[0]).toMatchObject({
        updateType: 'minor',
        automerge: false,
      });
      expect(config.automerge).toBeFalse();
    });

    it('displays the new version of a lock file update', () => {
      Object.assign(config.upgrades[0], {
        currentValue: '^4.1.0',
        newValue: '^4.1.0',
        newVersion: '4.1.3',
        isLockfileUpdate: true,
      });

      refreshBranchConfig(config, previousTargets);

      expect(config.upgrades[0].displayTo).toBe('4.1.3');
    });

    it.each(['isDigest', 'isPinDigest', 'isLockFileMaintenance'] as const)(
      'keeps the display target with %s',
      (flag) => {
        Object.assign(config.upgrades[0], {
          [flag]: true,
          displayTo: 'abcdef1',
          newValue: '4.1.11',
          newVersion: '4.1.11',
        });

        refreshBranchConfig(config, previousTargets);

        expect(config.upgrades[0].displayTo).toBe('abcdef1');
      },
    );

    it.each(['branch', 'upgrade'] as const)(
      'does not enable disabled %s automerge',
      (disabled) => {
        if (disabled === 'branch') {
          config.automerge = false;
        } else {
          config.upgrades[0].automerge = false;
        }
        config.upgrades[0].newValue = '4.1.11';
        config.upgrades[0].newVersion = '4.1.11';

        refreshBranchConfig(config, previousTargets);

        expect(config.automerge).toBeFalse();
      },
    );

    it.each([false, undefined])(
      'preserves unchanged branch automerge when upgrade automerge is %s',
      (automerge) => {
        config.automerge = true;
        config.upgrades[0].automerge = automerge;
        previousTargets.set(config.upgrades[0], { ...config.upgrades[0] });
        const original = structuredClone(config);

        refreshBranchConfig(config, previousTargets);

        expect(config).toEqual(original);
      },
    );

    it('checks unchanged upgrades when a changed branch aggregates automerge', () => {
      const unchanged = { ...config.upgrades[0], automerge: false };
      config.upgrades.push(unchanged);
      previousTargets.set(unchanged, { ...unchanged });
      config.upgrades[0].newValue = '4.1.11';
      config.upgrades[0].newVersion = '4.1.11';

      refreshBranchConfig(config, previousTargets);

      expect(config.automerge).toBeFalse();
    });

    it('disables branch automerge when an unchanged upgrade loses automerge', () => {
      config.upgrades[0].automerge = false;
      const original = structuredClone(config);

      refreshBranchConfig(config, previousTargets);

      expect(config).toEqual({ ...original, automerge: false });
    });

    it('disables branch automerge when a removed upgrade lost automerge', () => {
      const removed = { ...config.upgrades[0], depName: 'vitest' };
      previousTargets.set(removed, { ...removed });
      removed.automerge = false;

      refreshBranchConfig(config, previousTargets);

      expect(config.automerge).toBeFalse();
    });

    it('combines branch fields from the remaining upgrades only', () => {
      config = generateBranchConfig(
        [
          {
            depName: '@vitest/coverage-v8',
            labels: ['coverage'],
            addLabels: ['coverage-added'],
            additionalReviewers: ['coverage-team'],
            minimumGroupSize: 3,
            releaseTimestamp: '2026-11-20T10:00:00.000Z' as Timestamp,
          },
          {
            depName: 'oxlint',
            releaseTimestamp: '2026-11-17T10:00:00.000Z' as Timestamp,
          },
          { depName: 'vite' },
          {
            depName: 'vite-plus',
            labels: ['vitest'],
            minimumGroupSize: 2,
            releaseTimestamp: '2026-11-19T10:00:00.000Z' as Timestamp,
          },
          {
            depName: 'vitest',
            labels: ['vitest'],
            addLabels: ['vitest-added'],
            additionalReviewers: ['vitest-team'],
            minimumGroupSize: 2,
            releaseTimestamp: '2026-11-18T10:00:00.000Z' as Timestamp,
          },
        ].map((upgrade) => ({
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          versioning: 'npm',
          branchName: 'renovate/vitest-4.x',
          currentValue: '4.1.0',
          currentVersion: '4.1.0',
          newValue: '4.2.0',
          newVersion: '4.2.0',
          updateType: 'minor' as const,
          ...upgrade,
        })),
      );
      previousTargets = new Map(
        config.upgrades.map((upgrade) => [upgrade, { ...upgrade }]),
      );
      expect(config).toMatchObject({
        labels: ['coverage', 'vitest'],
        minimumGroupSize: 3,
        releaseTimestamp: '2026-11-20T10:00:00.000Z',
      });
      config.upgrades = config.upgrades.filter(
        (upgrade) => upgrade.depName !== '@vitest/coverage-v8',
      );

      refreshBranchConfig(config, previousTargets);

      expect(config).toMatchObject({
        labels: ['vitest'],
        addLabels: ['vitest-added'],
        additionalReviewers: ['vitest-team'],
        minimumGroupSize: 2,
        releaseTimestamp: '2026-11-19T10:00:00.000Z',
      });
    });

    it('recomputes the semantic commit type from the remaining upgrades', () => {
      config = generateBranchConfig(
        [
          { depName: 'react', semanticCommitType: 'fix' },
          { depName: 'vitest', semanticCommitType: 'chore' },
        ].map((upgrade) => ({
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          versioning: 'npm',
          branchName: 'renovate/vitest-4.x',
          currentValue: '4.1.0',
          currentVersion: '4.1.0',
          newValue: '4.2.0',
          newVersion: '4.2.0',
          updateType: 'minor' as const,
          semanticCommits: 'enabled' as const,
          semanticCommitScope: 'deps',
          ...upgrade,
        })),
      );
      previousTargets = new Map(
        config.upgrades.map((upgrade) => [upgrade, { ...upgrade }]),
      );
      expect(config.prTitle).toStartWith('fix(deps): ');
      config.upgrades = config.upgrades.filter(
        (upgrade) => upgrade.depName !== 'react',
      );

      refreshBranchConfig(config, previousTargets);

      expect(config.semanticCommitType).toBe('chore');
      expect(config.commitMessage).toStartWith('chore(deps): ');
      expect(config.prTitle).toStartWith('chore(deps): ');
    });

    it('preserves a grouped message with no version extra', () => {
      config.groupName = 'Vitest packages';
      config.isGroup = true;
      config.upgrades[0].commitMessageTopic = '{{{groupName}}}';
      delete config.upgrades[0].commitMessageExtra;
      config.upgrades[0].newValue = '4.1.11';
      config.upgrades[0].newVersion = '4.1.11';

      refreshBranchConfig(config, previousTargets);

      expect(config.commitMessage).toBe('Update Vitest packages');
      expect(config.prTitle).toBe('Update Vitest packages');
    });

    it('recompiles a synthesized version extra for different ranges', () => {
      config = generateBranchConfig(
        ['^4.2.0', '~4.2.0'].map((newValue) => ({
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          versioning: 'npm',
          branchName: 'renovate/vitest-4.x',
          depName: 'vitest',
          newValue,
          newVersion: '4.2.0',
          isRange: true,
        })),
      );
      previousTargets = new Map(
        config.upgrades.map((upgrade) => [upgrade, { ...upgrade }]),
      );
      expect(config.commitMessage).toBe('Update dependency vitest to v4.2.0');
      for (const upgrade of config.upgrades) {
        upgrade.newValue = '4.1.11';
        upgrade.newVersion = '4.1.11';
      }

      refreshBranchConfig(config, previousTargets);

      expect(config.commitMessage).toBe('Update dependency vitest to v4.1.11');
      expect(config.prTitle).toBe('Update dependency vitest to v4.1.11');
    });

    it('omits a shared version when a grouped target diverges', () => {
      config = generateBranchConfig(
        ['@vitest/coverage-v8', 'vitest'].map((depName) => ({
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          versioning: 'npm',
          branchName: 'renovate/vitest-4.x',
          depName,
          groupName: 'Vitest packages',
          newValue: '4.2.0',
          newVersion: '4.2.0',
          newMajor: 4,
          updateType: 'minor',
        })),
      );
      previousTargets = new Map(
        config.upgrades.map((upgrade) => [upgrade, { ...upgrade }]),
      );
      Object.assign(config.upgrades[1], {
        newValue: '5.0.0',
        currentVersion: '4.1.0',
        newVersion: '5.0.0',
      });

      refreshBranchConfig(config, previousTargets);

      expect(config).toMatchObject({
        commitMessage: 'Update Vitest packages',
        prTitle: 'Update Vitest packages (major)',
        updateType: 'major',
        isMajor: true,
        isBreaking: true,
        automerge: false,
        isGroup: true,
        groupName: 'Vitest packages',
      });
    });
  });

  describe('generateBranchConfig()', () => {
    it('does not group single upgrade by default', () => {
      const { groupSingleUpdates } = getConfig();
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          newVersion: '1.2.3',
          commitMessageExtra: 'to 1.2.3',
          groupName: 'some-group',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates,
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
      expect(res.isGroup).toBeUndefined();
      expect(res.recreateClosed).toBeFalse();
      expect(res.commitMessageExtra).toEqual('to 1.2.3');
    });

    it('groups single upgrade across multiple files', () => {
      const groupSingleUpdates = true;
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          newVersion: '2.0.0',
          commitMessageExtra: 'to v2',
          groupName: 'some-group',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates,
          group: {
            foo: 2,
          },
          packageFile: 'package.json',
        },
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          newVersion: '2.0.0',
          commitMessageExtra: 'to v2',
          groupName: 'some-group',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates,
          group: {
            foo: 2,
          },
          packageFile: 'packages/core/package.json',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBe('some-group');
      expect(res.isGroup).toBeTrue();
      expect(res.recreateClosed).toBeTrue();
      expect(res.commitMessageExtra).toBeUndefined();
    });

    it('does not group single upgrade when groupSingleUpdates is false', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          groupName: 'some-group',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates: false,
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
      expect(res.recreateClosed).toBeFalse();
    });

    it('does not group single upgrade without groupName even with groupSingleUpdates', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates: true,
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
    });

    it('does not group single upgrade with sharedVariableName', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          depName: 'some-dep',
          newVersion: '3.2.1',
          commitMessageExtra: 'to v3.2.1',
          groupName: 'spring-boot.version',
          sharedVariableName: 'spring-boot.version',
          prTitle: 'some-title',
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          groupSingleUpdates: true,
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
      expect(res.isGroup).toBeUndefined();
      expect(res.commitMessageExtra).toBe('to v3.2.1');
      expect(res.recreateClosed).toBeFalse();
    });

    it('handles lockFileMaintenance', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prTitle: 'some-title',
          isLockFileMaintenance: true,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        branchName: 'some-branch',
        prTitle: 'some-title',
        isLockFileMaintenance: true,
        upgrades: [
          {
            branchName: 'some-branch',
            prTitle: 'some-title',
            isLockFileMaintenance: true,
            recreateClosed: true,
          },
        ],
      });
    });

    it('sets minimumGroupSize based on upgrades', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prTitle: 'some-title',
          minimumGroupSize: 1,
        },
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prTitle: 'some-title',
          minimumGroupSize: 2,
        },
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prTitle: 'some-title',
          minimumGroupSize: 3,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.minimumGroupSize).toBe(3);

      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Multiple minimumGroupSize values found for this branch, using highest.',
      );
    });

    it('handles lockFileUpdate', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prTitle: 'some-title',
          isLockfileUpdate: true,
          currentValue: '^1.0.0',
          currentVersion: '1.0.0',
          lockedVersion: '1.0.0',
          newValue: '^1.0.0',
          newVersion: '1.0.1',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        branchName: 'some-branch',
        prTitle: 'some-title',
        isLockfileUpdate: true,
        currentValue: '^1.0.0',
        currentVersion: '1.0.0',
        lockedVersion: '1.0.0',
        newValue: '^1.0.0',
        newVersion: '1.0.1',
        prettyNewVersion: 'v1.0.1',
        upgrades: [
          {
            branchName: 'some-branch',
            prTitle: 'some-title',
            isLockfileUpdate: true,
            currentValue: '^1.0.0',
            currentVersion: '1.0.0',
            lockedVersion: '1.0.0',
            newValue: '^1.0.0',
            newVersion: '1.0.1',
            prettyNewVersion: 'v1.0.1',
          },
        ],
      });
    });

    it('does not group same upgrades', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          group: {
            foo: 2,
          },
        },
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
      expect(res.recreateClosed).toBeFalse();
    });

    it('keeps the version extra templated for different ranges of one version', () => {
      const res = generateBranchConfig(
        ['^4.2.0', '~4.2.0'].map((newValue) => ({
          ...getConfig(),
          major: undefined,
          manager: 'npm',
          branchName: 'renovate/vitest-4.x',
          depName: 'vitest',
          newValue,
          newVersion: '4.2.0',
          isRange: true,
        })),
      );

      expect(res.commitMessage).toBe('Update dependency vitest to v4.2.0');
      expect(res.upgrades.map((upgrade) => upgrade.commitMessageExtra)).toEqual(
        ['to v{{{newVersion}}}', 'to v{{{newVersion}}}'],
      );
    });

    it('groups multiple upgrades same version', () => {
      const branch: BranchUpgradeConfig[] = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          automerge: true,
          constraints: {
            // @ts-expect-error -- intentionally using invalid constraint names
            foo: '1.0.0',
          },
        },
        {
          manager: 'some-manager',
          depName: 'some-other-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-06T20:01:41+00:00' as Timestamp,
          automerge: false,
          constraints: {
            // @ts-expect-error -- intentionally using invalid constraint names
            foo: '1.0.0',
            bar: '2.0.0',
          },
        },
        {
          manager: 'some-manager',
          depName: 'another-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-06T20:01:41+00:00' as Timestamp,
          automerge: false,
        },
      ];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeDefined();
      expect(res.releaseTimestamp).toBe('2017-02-07T20:01:41+00:00');
      expect(res.automerge).toBeFalse();
      expect(res.constraints).toEqual({
        foo: '1.0.0',
        bar: '2.0.0',
      });
      expect(res.recreateClosed).toBe(false);
    });

    it('merges extractedConstraints of all upgrades', () => {
      const branch: BranchUpgradeConfig[] = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          extractedConstraints: { python: '==3.11' },
        },
        {
          manager: 'some-manager',
          depName: 'some-other-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          extractedConstraints: { poetry: '1.8.0' },
        },
        {
          manager: 'some-manager',
          depName: 'another-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
        },
      ];
      const res = generateBranchConfig(branch);
      expect(res.extractedConstraints).toEqual({
        python: '==3.11',
        poetry: '1.8.0',
      });
    });

    it('sets the shared constraints for the package files next to their own extractedConstraints', () => {
      const sharedConstraints = [
        sharedConstraint('tools.toml', {
          node: '20',
          pnpm: '9',
          rust: '1.80.0',
        }),
        sharedConstraint('apps/web/tools.toml', { pnpm: '10', rust: null }),
      ];
      const branch: BranchUpgradeConfig[] = [
        {
          manager: 'npm',
          packageFile: 'apps/web/package.json',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          extractedConstraints: { node: '22', rust: '1.79.0' },
        },
        {
          manager: 'tools',
          packageFile: 'tools.toml',
          depName: 'some-tool',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
        },
      ];

      const res = generateBranchConfig(branch, sharedConstraints);

      expect(res.extractedConstraints).toEqual({ node: '22', rust: '1.79.0' });
      expect(res.sharedConstraints).toEqual({ node: '20', pnpm: '10' });
      expect(res.upgrades[0].extractedConstraints).toEqual({
        node: '22',
        rust: '1.79.0',
      });
      expect(res.upgrades[0].sharedConstraints).toEqual({
        node: '20',
        pnpm: '10',
      });
      expect(res.upgrades[1]).not.toHaveProperty('sharedConstraints');
    });

    it.each`
      manager             | packageFile              | depName   | currentValue | newValue    | consumer   | constraint
      ${'rust-toolchain'} | ${'rust-toolchain.toml'} | ${'rust'} | ${'1.84.0'}  | ${'1.91.1'} | ${'cargo'} | ${'rust'}
      ${'mise'}           | ${'mise.toml'}           | ${'node'} | ${'20.11.0'} | ${'22.1.0'} | ${'npm'}   | ${'node'}
    `(
      'uses the new $constraint version of a $manager update in the same branch',
      ({
        manager,
        packageFile,
        depName,
        currentValue,
        newValue,
        consumer,
        constraint,
      }) => {
        const sharedConstraints = [
          sharedConstraint(
            packageFile,
            { [constraint]: currentValue },
            manager,
            depName,
          ),
        ];
        const toolUpgrade: BranchUpgradeConfig = {
          manager,
          packageFile,
          depName,
          branchName: 'some-branch',
          currentValue,
          newValue,
          newVersion: newValue,
        };
        const consumerUpgrade: BranchUpgradeConfig = {
          manager: consumer,
          packageFile: 'crates/foo/package-file',
          depName: 'some-dep',
          branchName: 'some-branch',
        };

        const grouped = generateBranchConfig(
          [toolUpgrade, consumerUpgrade],
          sharedConstraints,
        );
        const other = generateBranchConfig(
          [{ ...consumerUpgrade, branchName: 'other-branch' }],
          sharedConstraints,
        );

        expect(grouped.sharedConstraints).toEqual({
          [constraint]: newValue,
        });
        expect(grouped.upgrades[1].sharedConstraints).toEqual({
          [constraint]: newValue,
        });
        expect(other.sharedConstraints).toEqual({
          [constraint]: currentValue,
        });
      },
    );

    it('uses the new value of a tool constraint which the branch updates', () => {
      const branch: BranchUpgradeConfig[] = [
        {
          manager: 'renovate-config',
          depName: 'golang',
          depType: 'tool-constraint',
          branchName: 'some-branch',
          currentValue: '1.25',
          newValue: '1.27',
          constraints: { golang: '1.25', node: '22' },
        },
        {
          manager: 'mise',
          depName: 'go',
          branchName: 'some-branch',
          currentValue: '1.24.4',
          newValue: '1.27.0',
          constraints: { golang: '1.25' },
        },
      ];
      const res = generateBranchConfig(branch);
      expect(res.upgrades.map((upgrade) => upgrade.constraints)).toEqual([
        { golang: '1.27' },
        { golang: '1.27', node: '22' },
      ]);
    });

    it('keeps a different constraint value configured via `packageRules`', () => {
      const branch: BranchUpgradeConfig[] = [
        {
          manager: 'renovate-config',
          depName: 'golang',
          depType: 'tool-constraint',
          branchName: 'some-branch',
          currentValue: '1.25',
          newValue: '1.27',
          constraints: { golang: '1.25' },
        },
        {
          manager: 'gomod',
          depName: 'github.com/some/module',
          branchName: 'some-branch',
          currentValue: 'v1.0.0',
          newValue: 'v1.1.0',
          constraints: { golang: '1.24' },
        },
      ];
      const res = generateBranchConfig(branch);
      expect(
        res.upgrades.map((upgrade) => upgrade.constraints),
      ).toIncludeSameMembers([{ golang: '1.27' }, { golang: '1.24' }]);
    });

    it('groups major updates with different versions but same newValue, no recreateWhen', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          isMajor: true,
          newMajor: 5,
        },
        {
          manager: 'some-manager',
          depName: 'some-other-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '5.2.0',
          newVersion: '5.2.0',
          isMajor: true,
          newMajor: 5,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeDefined();
      expect(res.recreateClosed).toBeFalsy();
    });

    it('groups multiple digest updates immortally', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra: 'to {{{newDigestShort}}}',
          newValue: '5.1.2',
          newDigest: 'sha256:abcdef123',
          isDigest: true,
        },
        {
          manager: 'some-manager',
          depName: 'some-other-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra: 'to {{{newDigestShort}}}',
          newValue: '5.2.0',
          newDigest: 'sha256:abcdef987654321',
          isDigest: true,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeDefined();
      expect(res.recreateClosed).toBeTrue();
    });

    it('recreates grouped pin & pinDigest', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          isPinDigest: true,
          updateType: 'pinDigest',
          newValue: 'v2',
          newDigest: 'dc323e67f16fb5f7663d20ff7941f27f5809e9b6',
        },
        {
          ...requiredDefaultOptions,
          updateType: 'pin',
          isPin: true,
          newValue: "'2.2.0'",
          newVersion: '2.2.0',
          newMajor: 2,
        },
      ] as BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeTrue();
    });

    it('does not recreate grouped pin & pinDigest when closed if recreateWhen=never', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          isPinDigest: true,
          updateType: 'pinDigest',
          newValue: 'v2',
          newDigest: 'dc323e67f16fb5f7663d20ff7941f27f5809e9b6',
          recreateWhen: 'never',
        },
        {
          ...requiredDefaultOptions,
          updateType: 'pin',
          isPin: true,
          newValue: "'2.2.0'",
          newVersion: '2.2.0',
          newMajor: 2,
          recreateWhen: 'never',
        },
      ] as BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeFalse();
    });

    it('recreates grouped pin', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          updateType: 'pin',
          isPin: true,
          newValue: "'2.2.0'",
          newVersion: '2.2.0',
          newMajor: 2,
          manager: 'some-manager',
          branchName: 'some-branch',
        },
        {
          ...requiredDefaultOptions,
          updateType: 'pin',
          isPin: true,
          newValue: "'3.2.0'",
          newVersion: '3.2.0',
          newMajor: 3,
          manager: 'some-manager',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeTrue();
    });

    it('recreates grouped pinDigest', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          isPinDigest: true,
          newDigest: 'abcd',
          newValue: 'v3',
          updateType: 'pinDigest',
          manager: 'some-manager',
          branchName: 'some-branch',
        },
        {
          ...requiredDefaultOptions,
          isPinDigest: true,
          newDigest: 'dcba',
          newMajor: 2,
          newValue: 'v2',
          updateType: 'pinDigest',
          manager: 'some-manager',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeTrue();
    });

    it('skips appending baseBranch and updateType to prTitle when prTitleStrict is true', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'depB',
          groupName: 'some-group',
          branchName: 'some-branch',
          commitMessage:
            '{{{groupName}}} {{{commitMessageExtra}}} {{{commitMessageSuffix}}}',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{prettyNewVersion}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          updateType: 'minor',
          separateMinorPatch: true,
          prTitleStrict: true,
        },
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          commitMessage:
            '{{{groupName}}} {{{commitMessageExtra}}} {{{commitMessageSuffix}}}',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{prettyNewVersion}}{{/if}}',
          newValue: '1.1.0',
          newVersion: '1.1.0',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-08T20:01:41+00:00' as Timestamp,
          updateType: 'minor',
          separateMinorPatch: true,
          prTitleStrict: true,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        foo: 2,
        isGroup: true,
        recreateClosed: true,
        prTitle: 'some-group',
        commitMessage: 'some-group',
        groupName: 'some-group',
        releaseTimestamp: '2017-02-08T20:01:41+00:00',
      });
    });

    it('groups multiple upgrades different version', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'depB',
          groupName: 'some-group',
          branchName: 'some-branch',
          commitMessage:
            '{{{groupName}}} {{{commitMessageExtra}}} {{{commitMessageSuffix}}}',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{prettyNewVersion}}{{/if}}',
          newValue: '5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
          updateType: 'minor',
          separateMinorPatch: true,
        },
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          commitMessage:
            '{{{groupName}}} {{{commitMessageExtra}}} {{{commitMessageSuffix}}}',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{prettyNewVersion}}{{/if}}',
          newValue: '1.1.0',
          newVersion: '1.1.0',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-08T20:01:41+00:00' as Timestamp,
          updateType: 'minor',
          separateMinorPatch: true,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        foo: 2,
        isGroup: true,
        recreateClosed: true,
        prTitle: 'some-group (minor)',
        commitMessage: 'some-group',
        groupName: 'some-group',
        releaseTimestamp: '2017-02-08T20:01:41+00:00',
      });
    });

    it('groups multiple upgrades different version but same value', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'depB',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '^6.0',
          newVersion: '6.0.3',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
        },
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '^6.0',
          newVersion: '6.0.1',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-08T20:01:41+00:00' as Timestamp,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.isSingleVersion).toBeUndefined();
      expect(res.recreateClosed).toBeFalse();
      expect(res.groupName).toBeDefined();
      expect(res.releaseTimestamp).toBe('2017-02-08T20:01:41+00:00');
    });

    it('groups multiple upgrades different value but same version', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'depB',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '^6.0.1',
          newVersion: '6.0.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
        },
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '^6.0.0',
          newVersion: '6.0.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-08T20:01:41+00:00' as Timestamp,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.isSingleVersion).toBeUndefined();
      expect(res.recreateClosed).toBeFalse();
      expect(res.groupName).toBeDefined();
      expect(res.releaseTimestamp).toBe('2017-02-08T20:01:41+00:00');
    });

    it('groups multiple digest updates', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'foo/bar',
          groupName: 'foo docker images',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          isDigest: true,
          currentDigest: 'abcdefghijklmnopqrstuvwxyz',
          newDigest: '123abcdefghijklmnopqrstuvwxyz',
          group: {
            foo: 2,
          },
        },
        {
          manager: 'some-manager',
          depName: 'foo/baz',
          groupName: 'foo docker images',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: 'zzzzzzzzzz',
          group: {
            foo: 2,
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeTrue();
      expect(res.groupName).toBeDefined();
    });

    it('pins digest to table', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          depName: 'foo-image',
          newDigest: 'abcdefg987612345',
          currentDigest: '',
          updateType: 'pinDigest',
          isPinDigest: true,
          manager: 'some-manager',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.upgrades[0].displayFrom).toBe('');
      expect(res.upgrades[0].displayTo).toBe('abcdefg');
    });

    it('fixes different messages', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '>= 5.1.2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-07T20:01:41+00:00' as Timestamp,
        },
        {
          manager: 'some-manager',
          depName: 'depA',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          commitMessageExtra:
            'to {{#if isMajor}}{{prettyNewMajor}}{{else}}{{#unless isRange}}v{{/unless}}{{newValue}}{{/if}}',
          newValue: '^5,1,2',
          newVersion: '5.1.2',
          group: {
            foo: 2,
          },
          releaseTimestamp: '2017-02-08T20:01:41+00:00' as Timestamp,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.groupName).toBeUndefined();
    });

    it('uses semantic commits', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: 'package',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          group: {
            foo: 2,
          },
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(package): update dependency some-dep to v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(package): update dependency some-dep to v1.2.0',
      );
    });

    it('uses semantic commits without a scope', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];

      const res = generateBranchConfig(branch);

      expect(res.commitMessage).toBe(
        'chore: update dependency some-dep to v1.2.0',
      );
    });

    it('calculates the highest priority semanticCommitType', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: 'package',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          branchName: 'some-branch',
        },
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          semanticCommits: 'enabled',
          semanticCommitType: 'feat',
          semanticCommitScope: 'package',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          branchName: 'some-branch',
        },
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          semanticCommits: 'enabled',
          semanticCommitType: 'fix',
          semanticCommitScope: 'package',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'feat(package): update dependency some-dep to v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'feat(package): update dependency some-dep to v1.2.0',
      );
    });

    it('scopes monorepo commits', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'package.json',
          baseDir: '',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{baseDir}}',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          group: {
            foo: 2,
          },
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('chore(): update dependency some-dep to v1.2.0');
      expect(res.commitMessage).toBe(
        'chore(): update dependency some-dep to v1.2.0',
      );
    });

    it('scopes monorepo commits with nested package files using parent directory', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          commitBodyTable: false,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          parentDir: 'bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{parentDir}}',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          group: {
            foo: 2,
          },
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(bar): update dependency some-dep to v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(bar): update dependency some-dep to v1.2.0',
      );
    });

    it('scopes monorepo commits with nested package files using base directory', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          packageFileDir: 'foo/bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{packageFileDir}}',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          group: {
            foo: 2,
          },
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(foo/bar): update dependency some-dep to v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(foo/bar): update dependency some-dep to v1.2.0',
      );
    });

    it('use prettyVersion in pr title when there is a v', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          packageFileDir: 'foo/bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{packageFileDir}}',
          commitMessageExtra: '{{prettyNewVersion}}',
          newValue: 'v1.2.0',
          isSingleVersion: true,
          newVersion: 'v1.2.0',
          manager: 'some-manager',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(foo/bar): update dependency some-dep v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(foo/bar): update dependency some-dep v1.2.0',
      );
    });

    it('use prettyVersion in pr title there is no v', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          packageFileDir: 'foo/bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{packageFileDir}}',
          commitMessageExtra: '{{prettyNewVersion}}',
          newValue: '3.2.0',
          newVersion: '3.2.0',
          newMajor: 3,
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(foo/bar): update dependency some-dep v3.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(foo/bar): update dependency some-dep v3.2.0',
      );
    });

    it('use newMajor in pr title with v', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          packageFileDir: 'foo/bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{packageFileDir}}',
          commitMessageExtra: '{{prettyNewMajor}}',
          newValue: '3.2.0',
          newVersion: '3.2.0',
          newMajor: 3,
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('chore(foo/bar): update dependency some-dep v3');
      expect(res.commitMessage).toBe(
        'chore(foo/bar): update dependency some-dep v3',
      );
    });

    it('Default commitMessageExtra pr title', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          packageFile: 'foo/bar/package.json',
          packageFileDir: 'foo/bar',
          semanticCommits: 'enabled',
          semanticCommitType: 'chore',
          semanticCommitScope: '{{packageFileDir}}',
          newValue: 'v1.2.0',
          isSingleVersion: true,
          newVersion: 'v1.2.0',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(foo/bar): update dependency some-dep to v1.2.0',
      );
      expect(res.commitMessage).toBe(
        'chore(foo/bar): update dependency some-dep to v1.2.0',
      );
    });

    it('adds commit message body', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          commitBody: '[skip-ci]',
          newValue: '1.2.0',
          isSingleVersion: true,
          newVersion: '1.2.0',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('Update dependency some-dep to v1.2.0');
      expect(res.commitMessage).toBe('Update dependency some-dep to v1.2.0');
    });

    it('supports manual prTitle', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          prTitle: 'Upgrade {{depName}}',
          toLowerCase: true,
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('upgrade some-dep');
      expect(res.commitMessage).toBe('update dependency some-dep to');
    });

    describe('url userinfo in dependency names', () => {
      it.each`
        depName                                          | expected
        ${'https://user:token@git.example.com/org/repo'} | ${'https://git.example.com/org/repo'}
        ${'https://${USER}@git.example.com/org/repo'}    | ${'https://${USER}@git.example.com/org/repo'}
        ${'ssh://git@git.example.com/org/repo'}          | ${'ssh://git@git.example.com/org/repo'}
      `(
        'uses $expected in commit message and PR title',
        ({ depName, expected }: { depName: string; expected: string }) => {
          const branch = [
            {
              ...requiredDefaultOptions,
              manager: 'some-manager',
              depName,
              newValue: '1.2.0',
              isSingleVersion: true,
              newVersion: '1.2.0',
              branchName: 'some-branch',
            },
          ] satisfies BranchUpgradeConfig[];

          const res = generateBranchConfig(branch);

          expect(res.commitMessage).toBe(
            `Update dependency ${expected} to v1.2.0`,
          );
          expect(res.prTitle).toBe(`Update dependency ${expected} to v1.2.0`);
        },
      );

      it('removes credentials from a lowercased commit message and manual PR title', () => {
        const branch = [
          {
            ...requiredDefaultOptions,
            manager: 'some-manager',
            depName: 'https://User:Token@git.example.com/org/repo',
            semanticCommits: 'enabled',
            semanticCommitType: 'chore',
            prTitle: 'Upgrade {{depName}}',
            newValue: '1.2.0',
            isSingleVersion: true,
            newVersion: '1.2.0',
            branchName: 'some-branch',
          },
        ] satisfies BranchUpgradeConfig[];

        const res = generateBranchConfig(branch);

        expect(res.commitMessage).toBe(
          'chore: update dependency https://git.example.com/org/repo to v1.2.0',
        );
        expect(res.prTitle).toBe('upgrade https://git.example.com/org/repo');
      });

      it('removes credentials from a group PR title and commit message', () => {
        const group = {
          commitMessageTopic: '{{{groupName}}}',
          prTitle: 'Update {{{groupName}}} to {{{newValue}}}',
        };
        const branch = [
          {
            ...requiredDefaultOptions,
            manager: 'some-manager',
            depName: 'https://user:token@git.example.com/org/repo',
            groupName: 'https://user:token@git.example.com/org/repo',
            groupSingleUpdates: true,
            newValue: '1.2.0',
            newVersion: '1.2.0',
            branchName: 'some-branch',
            group,
          },
          {
            ...requiredDefaultOptions,
            manager: 'some-manager',
            depName: 'https://user:token@git.example.com/org/other',
            groupName: 'https://user:token@git.example.com/org/repo',
            groupSingleUpdates: true,
            newValue: '1.2.0',
            newVersion: '1.2.0',
            branchName: 'some-branch',
            group,
          },
        ] satisfies BranchUpgradeConfig[];

        const res = generateBranchConfig(branch);

        expect(res.isGroup).toBeTrue();
        expect(res.prTitle).toBe(
          'Update https://git.example.com/org/repo to 1.2.0',
        );
        expect(res.commitMessage).not.toContain('token');
        expect(res.commitMessage).toContain('https://git.example.com/org/repo');
      });

      it('removes credentials from the commit body table', () => {
        const branch = [
          {
            ...requiredDefaultOptions,
            manager: 'some-manager',
            commitBodyTable: true,
            datasource: 'git-tags',
            depName: 'repo',
            packageName: 'https://user:token@git.example.com/org/repo',
            currentValue: '1.0.0',
            currentVersion: '1.0.0',
            newValue: '1.2.0',
            newVersion: '1.2.0',
            branchName: 'some-branch',
          },
        ] satisfies BranchUpgradeConfig[];

        const res = generateBranchConfig(branch);

        expect(res.commitMessage).toContain(
          '| https://git.example.com/org/repo |',
        );
        expect(res.commitMessage).not.toContain('token');
      });
    });

    it('handles @types specially', () => {
      const branch = [
        {
          manager: 'some-manager',
          commitBodyTable: true,
          datasource: NpmDatasource.id,
          depName: '@types/some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-title',
          currentValue: '0.5.7',
          currentVersion: '0.5.7',
          newValue: '0.5.8',
          newVersion: '0.5.8',
          group: {},
        },
        {
          commitBodyTable: true,
          datasource: NpmDatasource.id,
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          group: {},
        },
        {
          commitBodyTable: true,
          datasource: NpmDatasource.id,
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-other-title',
          newValue: '1.0.0',
          group: {},
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.recreateClosed).toBeFalse();
      expect(res.groupName).toBeUndefined();
      expect(res).toMatchObject({
        hasTypes: true,
        upgrades: [
          {
            manager: 'some-manager',
            depName: 'some-dep',
            branchName: 'some-branch',
            newValue: '0.6.0',
          },
          {
            manager: 'some-manager',
            depName: 'some-dep',
            branchName: 'some-branch',
            newValue: '1.0.0',
          },
          {
            manager: 'some-manager',
            depName: '@types/some-dep',
            branchName: 'some-branch',
            newValue: '0.5.8',
          },
        ],
      });
    });

    it('handles @types specially (reversed)', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          labels: ['a', 'c'],
          group: {},
        },
        {
          commitBodyTable: true,
          datasource: NpmDatasource.id,
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-other-title',
          newValue: '1.0.0',
          labels: ['a', 'b'],
          group: {},
        },
        {
          manager: 'some-manager',
          depName: '@types/some-dep',
          groupName: null as never,
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.5.7',
          labels: ['a'],
          group: {},
        },
      ] satisfies BranchUpgradeConfig[];
      expect(generateBranchConfig(branch)).toMatchObject({
        labels: ['a', 'c', 'b'],
        upgrades: [
          {
            manager: 'some-manager',
            depName: 'some-dep',
            branchName: 'some-branch',
            newValue: '0.6.0',
            labels: ['a', 'c'],
          },
          {
            manager: 'some-manager',
            depName: 'some-dep',
            branchName: 'some-branch',
            newValue: '1.0.0',
            labels: ['a', 'b'],
          },
          {
            manager: 'some-manager',
            depName: '@types/some-dep',
            branchName: 'some-branch',
            newValue: '0.5.7',
            labels: ['a'],
          },
        ],
      });
    });

    it('handles upgrades', () => {
      const baseBranchesUpdates = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          hasBaseBranches: true,
          baseBranch: 'base-branch',
          fileReplacePosition: 5,
        },
      ];
      expect(generateBranchConfig(baseBranchesUpdates)).toMatchObject({
        prTitle: 'some-title (base-branch)',
      });
      const separateMinorUpdates = [
        {
          ...requiredDefaultOptions,
          commitMessageExtra: '',
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          isGroup: true,
          separateMinorPatch: true,
          updateType: 'minor' as UpdateType,
          fileReplacePosition: 1,
        },
      ];
      expect(generateBranchConfig(separateMinorUpdates)).toMatchObject({
        prTitle: 'some-title (minor)',
      });
      const separateMajorUpdates = [
        {
          ...requiredDefaultOptions,
          commitMessageExtra: '',
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          isGroup: true,
          separateMajorMinor: true,
          updateType: 'major' as UpdateType,
          fileReplacePosition: 2,
        },
      ];
      expect(generateBranchConfig(separateMajorUpdates)).toMatchObject({
        prTitle: 'some-title (major)',
      });
      const separatePatchUpdates = [
        {
          ...requiredDefaultOptions,
          commitMessageExtra: '',
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          isGroup: true,
          separateMajorMinor: true,
          separateMinorPatch: true,
          updateType: 'patch' as UpdateType,
          fileReplacePosition: 0,
        },
      ];
      expect(generateBranchConfig(separatePatchUpdates)).toMatchObject({
        prTitle: 'some-title (patch)',
      });
      const branch = [
        ...baseBranchesUpdates,
        ...separateMinorUpdates,
        ...separateMajorUpdates,
        ...separatePatchUpdates,
      ] satisfies BranchUpgradeConfig[];
      expect(generateBranchConfig(branch)).toMatchObject({
        prTitle: 'some-title (patch)',
      });

      // Does not append suffix when commitMessageExtra provides a version
      const majorWithVersionInTitle = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '2.0.0',
          newVersion: '2.0.0',
          newMajor: 2,
          prettyNewMajor: 'v2',
          commitMessageExtra: 'to v2',
          isGroup: true,
          separateMajorMinor: true,
          updateType: 'major' as UpdateType,
          fileReplacePosition: 0,
        },
      ];
      expect(generateBranchConfig(majorWithVersionInTitle)).toMatchObject({
        prTitle: 'some-title',
      });
      const minorWithVersionInTitle = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '1.2.0',
          newVersion: '1.2.0',
          commitMessageExtra: 'to 1.2.0',
          isGroup: true,
          separateMinorPatch: true,
          updateType: 'minor' as UpdateType,
          fileReplacePosition: 0,
        },
      ];
      expect(generateBranchConfig(minorWithVersionInTitle)).toMatchObject({
        prTitle: 'some-title',
      });

      // Appends suffix when commitMessageExtra is non-version text
      const majorWithNonVersionExtra = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          depName: 'some-dep',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '2.0.0',
          newVersion: '2.0.0',
          newMajor: 2,
          prettyNewMajor: 'v2',
          commitMessageExtra: 'from upstream',
          isGroup: true,
          separateMajorMinor: true,
          updateType: 'major' as UpdateType,
          fileReplacePosition: 0,
        },
      ];
      expect(generateBranchConfig(majorWithNonVersionExtra)).toMatchObject({
        prTitle: 'some-title (major)',
      });
    });

    it('combines prBodyColumns', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prBodyColumns: ['column-a', 'column-b'],
        },
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          prBodyColumns: ['column-c', 'column-b', 'column-a'],
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prBodyColumns).toEqual(['column-a', 'column-b', 'column-c']);
    });

    it('sorts upgrades, without position first', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep1',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          fileReplacePosition: 1,
        },
        {
          manager: 'some-manager',
          depName: 'some-dep2',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          fileReplacePosition: undefined,
        },
        {
          manager: 'some-manager',
          depName: 'some-dep3',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          fileReplacePosition: 4,
        },
        {
          manager: 'some-manager',
          depName: 'some-dep4',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
          fileReplacePosition: undefined,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(
        res.upgrades.map((upgrade) => upgrade.fileReplacePosition),
      ).toStrictEqual([undefined, undefined, 4, 1]);
    });

    it('passes through pendingChecks', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          pendingChecks: true,
        },
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          pendingChecks: true,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.pendingChecks).toBeTrue();
      expect(res.upgrades).toHaveLength(2);
    });

    it('filters pendingChecks', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          pendingChecks: true,
        },
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.pendingChecks).toBeUndefined();
      expect(res.upgrades).toHaveLength(1);
    });

    it('displays pending versions', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'No pending version',
        },
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'One pending version',
          pendingVersions: ['1.1.0'],
        },
        {
          manager: 'some-manager',
          depName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'Two pending versions',
          pendingVersions: ['1.1.0', '1.1.1'],
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.upgrades.map((u) => u.displayPending)).toStrictEqual([
        '',
        '`1.1.0`',
        '`1.1.1` (+1)',
      ]);
    });

    it('merge excludeCommitPaths if appears in upgrade', () => {
      const branch = [
        {
          manager: 'some-manager',
          depName: 'some-dep1',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.6.0',
        },
        {
          manager: 'some-other-manager',
          depName: 'some-dep2',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.8.0',
          excludeCommitPaths: ['some/path', 'some/other/path'],
        },
        {
          manager: 'some-manager-3',
          depName: 'some-dep3',
          branchName: 'some-branch',
          prTitle: 'some-title',
          newValue: '0.9.0',
          excludeCommitPaths: ['some/path', 'some/other-manager/path'],
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      const excludeCommitPaths = coerceArray(res.excludeCommitPaths);
      expect(excludeCommitPaths.sort()).toStrictEqual(
        ['some/path', 'some/other/path', 'some/other-manager/path'].sort(),
      );
    });

    it('generates pretty version name properly', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          depName: 'some-dep',
          isSingleVersion: true,
          manager: 'some-manager',
          newValue: 'foo-pkg-v3.2.1',
          newVersion: 'foo-pkg-v3.2.1',
          semanticCommits: 'enabled',
          semanticCommitScope: 'package',
          semanticCommitType: 'chore',
          branchName: 'some-branch',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe(
        'chore(package): update dependency some-dep to foo-pkg-v3.2.1',
      );
      expect(res.commitMessage).toBe(
        'chore(package): update dependency some-dep to foo-pkg-v3.2.1',
      );
    });

    it('prevents issue with duplicating "v" character', () => {
      const branch = [
        {
          manager: 'some-manager',
          branchName: 'some-branch',
          commitMessage: 'update to vv1.2.0',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('update to v1.2.0');
      expect(res.commitMessage).toBe('update to v1.2.0');
    });

    it('apply semanticCommits and commitMessagePrefix together', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          commitMessagePrefix: 'PATCH:',
          depName: 'some-dep',
          manager: 'some-manager',
          newValue: '1.2.0',
          semanticCommits: 'enabled',
          semanticCommitScope: null,
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('PATCH: Update dependency some-dep to 1.2.0');
      expect(res.commitMessage).toBe(
        'PATCH: Update dependency some-dep to 1.2.0',
      );
    });

    it('dedupes duplicate table rows', () => {
      const branch = [
        {
          commitBodyTable: true,
          manager: 'some-manager',
          datasource: NpmDatasource.id,
          depName: 'some-dep',
          packageName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          currentVersion: '5.1.0',
          newVersion: '5.1.2',
        },
        {
          commitBodyTable: true,
          manager: 'some-manager',
          datasource: 'docker',
          depName: 'some-dep',
          packageName: 'some-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          currentVersion: '5.1.0',
          newVersion: '5.1.2',
        },
        {
          commitBodyTable: true,
          manager: 'some-manager',
          datasource: NpmDatasource.id,
          depName: 'another-dep',
          packageName: 'another-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          currentVersion: '5.1.1',
          newVersion: '5.1.2',
        },
        {
          commitBodyTable: true,
          manager: 'some-manager',
          datasource: NpmDatasource.id,
          depName: 'another-dep',
          packageName: 'another-dep',
          groupName: 'some-group',
          branchName: 'some-branch',
          prTitle: 'some-title',
          currentVersion: '5.1.1',
          newVersion: '5.1.2',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.commitMessage?.trim()).toBe(codeBlock`
        | datasource | package     | from  | to    |
        | ---------- | ----------- | ----- | ----- |
        | npm        | another-dep | 5.1.1 | 5.1.2 |
        | npm        | some-dep    | 5.1.0 | 5.1.2 |
        | docker     | some-dep    | 5.1.0 | 5.1.2 |
      `);
      expect([
        // oxlint-disable-next-line renovate/prefer-coerce-array -- matchAll() yields an iterator, which coerceArray() does not accept
        ...(res.commitMessage?.matchAll(/another-dep/g) ?? []),
      ]).toBeArrayOfSize(1);
      expect([
        // oxlint-disable-next-line renovate/prefer-coerce-array -- matchAll() yields an iterator, which coerceArray() does not accept
        ...(res.commitMessage?.matchAll(/some-dep/g) ?? []),
      ]).toBeArrayOfSize(2);
    });

    it('using commitMessagePrefix without separator', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          commitMessagePrefix: '🆙',
          depName: 'some-dep',
          manager: 'some-manager',
          newValue: '1.2.0',
          commitMessageAction: 'Update',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.prTitle).toBe('🆙 Update dependency some-dep to 1.2.0');
      expect(res.commitMessage).toBe('🆙 Update dependency some-dep to 1.2.0');
    });

    it('merges additionalReviewers', () => {
      const upgrades = [
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          additionalReviewers: ['foo'],
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          additionalReviewers: ['bar'],
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(upgrades);
      expect(res.additionalReviewers).toEqual(['foo', 'bar']);
    });

    it('merges depTypes', () => {
      const upgrades = [
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'devDependencies',
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'dependencies',
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'devDependencies',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(upgrades);
      expect(res.depTypes).toEqual(['dependencies', 'devDependencies']);
    });

    it('depTypes is available on each branch upgrade object', () => {
      const upgrades = [
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'devDependencies',
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'dependencies',
        },
        {
          ...requiredDefaultOptions,
          branchName: 'some-branch',
          manager: 'some-manager',
          depType: 'devDependencies',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(upgrades);

      expect(res.depTypes).toEqual(['dependencies', 'devDependencies']);

      for (const upgrade of res.upgrades) {
        expect(upgrade.depTypes).toEqual(res.depTypes);
      }
    });

    it('allows upgrades in commitMessage', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          branchName: 'dep1',
          depName: 'dep1',
          commitMessagePrefix:
            '{{#each upgrades}}{{{prBodyDefinitions.Issue}}} {{/each}}',
          newVersion: '1.2.0',
          newValue: '1.2.0',
          updateType: 'minor',
          fileReplacePosition: 1,
          prBodyDefinitions: {
            Issue: 'I1',
          },
        },
      ] satisfies BranchUpgradeConfig[];

      expect(generateBranchConfig(branch)).toMatchObject({
        commitMessage: 'I1 Update dependency dep1 to 1.2.0',
        prTitle: 'I1 Update dependency dep1 to 1.2.0',
      });
    });

    it('allows upgrades in commitMessage (group)', () => {
      const commonOptions = {
        ...requiredDefaultOptions,
        manager: 'some-manager',
        branchName: 'deps',
        groupName: 'deps',
        group: {
          commitMessageTopic: '{{{groupName}}}',
          commitMessagePrefix:
            '{{#each upgrades}}{{{prBodyDefinitions.Issue}}} {{/each}}',
        },
      };

      const branch = [
        {
          ...commonOptions,
          depName: 'dep1',
          newVersion: '1.2.0',
          newValue: '1.2.0',
          updateType: 'minor',
          fileReplacePosition: 1,
          prBodyDefinitions: {
            Issue: 'I1',
          },
        },
        {
          ...commonOptions,
          depName: 'dep2',
          newVersion: '1.0.0',
          newValue: '1.0.0',
          updateType: 'major',
          fileReplacePosition: 2,
          prBodyDefinitions: {
            Issue: 'I2',
          },
        },
        {
          ...commonOptions,
          depName: 'dep3',
          newVersion: '1.2.3',
          newValue: '1.2.3',
          updateType: 'patch',
          fileReplacePosition: 0,
          prBodyDefinitions: {
            Issue: 'I3',
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        commitMessage: 'I3 I2 I1 Update deps',
        prTitle: 'I3 I2 I1 Update deps',
      });
    });

    it('sets skipArtifactsUpdate to false when no upgrades specify a value', () => {
      const commonOptions = {
        ...requiredDefaultOptions,
        manager: 'some-manager',
        branchName: 'deps',
      };

      const branch = [
        {
          ...commonOptions,
          depName: 'dep1',
          newVersion: '1.2.0',
          newValue: '1.2.0',
          updateType: 'minor',
          fileReplacePosition: 1,
          prBodyDefinitions: {
            Issue: 'I1',
          },
        },
        {
          ...commonOptions,
          depName: 'dep2',
          newVersion: '1.0.0',
          newValue: '1.0.0',
          updateType: 'major',
          fileReplacePosition: 2,
          prBodyDefinitions: {
            Issue: 'I2',
          },
        },
        {
          ...commonOptions,
          depName: 'dep3',
          newVersion: '1.2.3',
          newValue: '1.2.3',
          updateType: 'patch',
          fileReplacePosition: 0,
          prBodyDefinitions: {
            Issue: 'I3',
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        skipArtifactsUpdate: false,
      });
    });

    it('sets skipArtifactsUpdate to true when all upgrades specify true', () => {
      const commonOptions = {
        ...requiredDefaultOptions,
        manager: 'some-manager',
        branchName: 'deps',
      };

      const branch = [
        {
          ...commonOptions,
          depName: 'dep1',
          newVersion: '1.2.0',
          newValue: '1.2.0',
          updateType: 'minor',
          skipArtifactsUpdate: true,
          fileReplacePosition: 1,
          prBodyDefinitions: {
            Issue: 'I1',
          },
        },
        {
          ...commonOptions,
          depName: 'dep2',
          newVersion: '1.0.0',
          newValue: '1.0.0',
          updateType: 'major',
          skipArtifactsUpdate: true,
          fileReplacePosition: 2,
          prBodyDefinitions: {
            Issue: 'I2',
          },
        },
        {
          ...commonOptions,
          depName: 'dep3',
          newVersion: '1.2.3',
          newValue: '1.2.3',
          updateType: 'patch',
          skipArtifactsUpdate: true,
          fileReplacePosition: 0,
          prBodyDefinitions: {
            Issue: 'I3',
          },
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res).toMatchObject({
        skipArtifactsUpdate: true,
      });
    });

    it.each([true, false])(
      'sets skipArtifactsUpdate to false when not all upgrades specify true and first is $0',
      (first) => {
        const commonOptions = {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          branchName: 'deps',
        };

        const branch = [
          {
            ...commonOptions,
            depName: 'dep1',
            newVersion: '1.2.0',
            newValue: '1.2.0',
            updateType: 'minor',
            skipArtifactsUpdate: first,
            fileReplacePosition: 1,
            prBodyDefinitions: {
              Issue: 'I1',
            },
          },
          {
            ...commonOptions,
            depName: 'dep2',
            newVersion: '1.0.0',
            newValue: '1.0.0',
            updateType: 'major',
            fileReplacePosition: 2,
            prBodyDefinitions: {
              Issue: 'I2',
            },
          },
          {
            ...commonOptions,
            depName: 'dep3',
            newVersion: '1.2.3',
            newValue: '1.2.3',
            updateType: 'patch',
            skipArtifactsUpdate: true,
            fileReplacePosition: 0,
            prBodyDefinitions: {
              Issue: 'I3',
            },
          },
        ] satisfies BranchUpgradeConfig[];
        const res = generateBranchConfig(branch);
        expect(res).toMatchObject({
          skipArtifactsUpdate: false,
        });

        expect(logger.logger.debug).toHaveBeenCalledWith(
          {
            upgrades: [
              { depName: 'dep3', skipArtifactsUpdate: true },
              { depName: 'dep2', skipArtifactsUpdate: undefined },
              { depName: 'dep1', skipArtifactsUpdate: first },
            ],
          },
          'Mixed `skipArtifactsUpdate` values in upgrades. Artifacts will be updated.',
        );
      },
    );

    it('uses prettyDepType when already set', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          branchName: 'deps',
          prettyDepType: 'devDependency',
          depType: 'dev',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.upgrades[0].prettyDepType).toBe('devDependency');
    });

    it('falls back to depType when prettyDepType is not set', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          branchName: 'deps',
          depType: 'dev',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.upgrades[0].prettyDepType).toBe('dev');
    });

    it('defaults prettyDepType to dependency when neither prettyDepType nor depType is set', () => {
      const branch = [
        {
          ...requiredDefaultOptions,
          manager: 'some-manager',
          branchName: 'deps',
        },
      ] satisfies BranchUpgradeConfig[];
      const res = generateBranchConfig(branch);
      expect(res.upgrades[0].prettyDepType).toBe('dependency');
    });
  });
});
