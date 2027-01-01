import { codeBlock } from 'common-tags';
import { getConfig } from '../../../config/defaults.ts';
import type { PackageRule, RenovateConfig } from '../../../config/types.ts';
import { BazelDatasource } from '../../../modules/datasource/bazel/index.ts';
import * as bazel from '../../../modules/manager/bazel-module/index.ts';
import * as fs from '../../../util/fs/index.ts';
import * as mergeConfidence from '../../../util/merge-confidence/index.ts';
import { asTimestamp } from '../../../util/timestamp.ts';
import type { BranchUpgradeConfig } from '../../types.ts';
import { applyAdditionalUpdates } from '../../types.ts';
import { normalizeDepNames } from '../extract/manager-files.ts';
import { branchifyUpgrades } from './branchify.ts';

type TestPackageRule = PackageRule &
  Pick<BranchUpgradeConfig, 'minimumConfidence' | 'minimumGroupSize'>;

describe('workers/repository/updates/bazel-direct-dependencies', () => {
  const base = codeBlock`
    # Current defaults include 0.2.25
    bazel_dep(name = "gazelle", version = "0.2.25")
    bazel_dep(name = "rules_shell", version = "0.2.25")
    bazel_dep(name = "rules_cc", version = "0.2.25", repo_name = "cc")
  `;
  const candidate = base.replace(
    'name = "gazelle", version = "0.2.25"',
    'name = "gazelle", version = "0.2.26"',
  );
  const changes = [
    { depName: 'rules_cc', currentValue: '0.2.25', newValue: '0.2.26' },
  ];

  async function makeBranches(): Promise<
    Awaited<ReturnType<typeof branchifyUpgrades>>['branches']
  > {
    const path = 'nested/MODULE.bazel';
    const file = (await bazel.extractPackageFile(base, path))!;
    const registryUrl =
      file.registryUrls?.[0] ?? BazelDatasource.bazelCentralRepoUrl;
    for (const dep of file.deps) {
      normalizeDepNames(dep);
      Object.assign(dep, { registryUrl });
      dep.updates = [];
    }
    file.deps[0].updates = [
      { newValue: '0.2.26', newVersion: '0.2.26', updateType: 'patch' },
    ];
    file.deps[2].updates = [
      { newValue: '0.2.31', newVersion: '0.2.31', updateType: 'patch' },
    ];
    return (
      await branchifyUpgrades(config, {
        'bazel-module': [{ ...file, packageFile: path }],
      })
    ).branches;
  }

  let config: RenovateConfig;

  beforeEach(() => {
    config = getConfig();
    config.errors = [];
    config.warnings = [];
    config.baseBranch = 'main';
    config.internalChecksFilter = 'none';
    config.semanticCommits = 'disabled';
    config.timezone = 'UTC';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-06T12:00:00Z'));
    vi.spyOn(fs, 'readLocalFile').mockResolvedValue(null);
    vi.spyOn(fs, 'writeLocalFile').mockResolvedValue();
    vi.spyOn(BazelDatasource.prototype, 'getReleases').mockResolvedValue({
      releases: [
        { version: '0.2.25' },
        { version: '0.2.26', releaseTimestamp: asTimestamp('2025-01-01')! },
        { version: '0.2.31' },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('changes only the selected declaration and keeps its independent update', async () => {
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const secondary = branches.find((branch) => branch.depName === 'rules_cc')!;
    const original = structuredClone(primary.packageFiles);
    const originalUpgrades = structuredClone(primary.upgrades);

    const repaired = await { ...primary }[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toEqual(codeBlock`
      # Current defaults include 0.2.25
      bazel_dep(name = "gazelle", version = "0.2.26")
      bazel_dep(name = "rules_shell", version = "0.2.25")
      bazel_dep(name = "rules_cc", version = "0.2.26", repo_name = "cc")
    `);
    expect(primary.packageFiles).toEqual(original);
    expect(primary.upgrades).toEqual(originalUpgrades);
    expect(secondary.upgrades.map((upgrade) => upgrade.newValue)).toEqual([
      '0.2.31',
    ]);
  });

  const denied: { name: string; rules: TestPackageRule[] }[] = [
    {
      name: 'excluded exact version',
      rules: [{ allowedVersions: '/^0[.]2[.]31$/' }],
    },
    { name: 'disabled dependency', rules: [{ enabled: false }] },
    {
      name: 'disabled patch',
      rules: [{ matchUpdateTypes: ['patch'], enabled: false }],
    },
    { name: 'required release age', rules: [{ minimumReleaseAge: '1 month' }] },
    {
      name: 'required merge confidence',
      rules: [{ minimumConfidence: 'high' }],
    },
    {
      name: 'dashboard approval',
      rules: [{ dependencyDashboardApproval: true }],
    },
    { name: 'PR creation approval', rules: [{ prCreation: 'approval' }] },
    {
      name: 'minimum group size',
      rules: [{ minimumGroupSize: 2 }],
    },
    { name: 'separate schedule', rules: [{ schedule: ['on Tuesday'] }] },
    {
      name: 'different registry',
      rules: [{ registryUrls: ['https://example.org/registry'] }],
    },
    { name: 'different datasource', rules: [{ overrideDatasource: 'npm' }] },
    {
      name: 'enabled on a different base',
      rules: [
        { enabled: false },
        { matchBaseBranches: ['release'], enabled: true },
      ],
    },
  ];
  it.each(denied)('declines a repair for $name', async ({ rules }) => {
    config.packageRules = rules.map((rule) => ({
      matchPackageNames: ['rules_cc'],
      ...rule,
    }));
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('declines an ignored dependency', async () => {
    config.ignoreDeps = ['rules_cc'];
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toBeNull();
  });

  it('keeps the approval inherited by a grouped dependency on its own branch', async () => {
    config.packageRules = [
      {
        matchPackageNames: ['rules_cc'],
        groupName: 'toolchains',
        groupSingleUpdates: true,
        group: { dependencyDashboardApproval: true },
      },
    ];
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const secondary = branches.find((branch) => branch.depName === 'rules_cc')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(secondary.dependencyDashboardApproval).toBeTrue();
    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('keeps the primary group when its repair uses an independent dependency', async () => {
    config.packageRules = [
      {
        matchPackageNames: ['gazelle'],
        groupName: 'build tools',
        groupSingleUpdates: true,
      },
    ];
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(primary.groupName).toBe('build tools');
    expect(repaired).toContain('name = "rules_cc", version = "0.2.26"');
  });

  it('accepts the exact release from the configured Bazel registry', async () => {
    const registryUrl = 'https://example.org/bazel-registry';
    vi.mocked(fs.readLocalFile).mockResolvedValue(
      `common --registry=${registryUrl}`,
    );
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toContain('name = "rules_cc", version = "0.2.26"');
  });

  it('validates the full request before editing any declaration', async () => {
    config.packageRules = [
      { matchPackageNames: ['rules_shell'], enabled: false },
    ];
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(candidate, [
      ...changes,
      { depName: 'rules_shell', currentValue: '0.2.25', newValue: '0.2.26' },
    ]);

    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('does not let a later passing confidence check mask a pending dependency', async () => {
    const confidenceRule = {
      matchPackageNames: ['rules_cc', 'rules_shell'],
      minimumConfidence: 'high',
    } satisfies TestPackageRule;
    config.packageRules = [confidenceRule];
    vi.spyOn(mergeConfidence, 'getMergeConfidenceLevel').mockImplementation(
      (_datasource, packageName) =>
        Promise.resolve(packageName === 'rules_shell' ? 'low' : 'high'),
    );
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(candidate, [
      { depName: 'rules_shell', currentValue: '0.2.25', newValue: '0.2.26' },
      ...changes,
    ]);

    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('declines a proposed change to a dependency already planned on the branch', async () => {
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(candidate, [
      { depName: 'gazelle', currentValue: '0.2.25', newValue: '0.2.31' },
    ]);

    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it.each`
    reason             | manifest
    ${'unparseable'}   | ${'invalid MODULE.bazel'}
    ${'stale version'} | ${candidate.replace('name = "rules_cc", version = "0.2.25"', 'name = "rules_cc", version = "0.2.31"')}
  `(
    'declines a repair when the candidate manifest is $reason',
    async ({ manifest }) => {
      const branches = await makeBranches();
      const primary = branches.find((branch) => branch.depName === 'gazelle')!;

      const repaired = await primary[applyAdditionalUpdates]?.(
        manifest,
        changes,
      );

      expect(repaired).toBeNull();
      expect(fs.writeLocalFile).not.toHaveBeenCalled();
    },
  );

  it('declines a repair when the normal replacement finds no matching token', async () => {
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const file = primary.packageFiles!['bazel-module'][0];
    file.deps[2].replaceString = 'missing declaration at 0.2.25';

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('rejects a replacement that also changes an unrelated declaration', async () => {
    config.autoReplaceGlobalMatch = true;
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const file = primary.packageFiles!['bazel-module'][0];
    file.deps[2].replaceString = candidate;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(fs.writeLocalFile).toHaveBeenCalledWith(
      file.packageFile,
      expect.stringContaining('name = "rules_shell", version = "0.2.26"'),
    );
    expect(repaired).toBeNull();
  });

  it('leaves lockfile maintenance on its independent branch', async () => {
    config.lockFileMaintenance = { enabled: true };
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const maintenance = branches.find(
      (branch) => branch.isLockFileMaintenance,
    )!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(repaired).toContain('name = "rules_cc", version = "0.2.26"');
    expect(maintenance[applyAdditionalUpdates]).toBeUndefined();
  });

  it.each(['automerge', 'autoApprove'] as const)(
    'declines a repair that would inherit %s',
    async (key) => {
      config.packageRules = [{ matchPackageNames: ['gazelle'], [key]: true }];
      const branches = await makeBranches();
      const primary = branches.find((branch) => branch.depName === 'gazelle')!;

      const repaired = await primary[applyAdditionalUpdates]?.(
        candidate,
        changes,
      );

      expect(repaired).toBeNull();
    },
  );

  it('accepts a repair when both dependencies have compatible automerge rules', async () => {
    config.automerge = true;
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(primary.automerge).toBeTrue();
    expect(repaired).toContain('name = "rules_cc", version = "0.2.26"');
  });

  it('preserves required test status for PR creation without automerge', async () => {
    config.prCreation = 'status-success';
    config.packageRules = [
      { matchPackageNames: ['gazelle'], ignoreTests: true },
    ];
    const branches = await makeBranches();
    const primary = branches.find((branch) => branch.depName === 'gazelle')!;
    const secondary = branches.find((branch) => branch.depName === 'rules_cc')!;

    const repaired = await primary[applyAdditionalUpdates]?.(
      candidate,
      changes,
    );

    expect(primary.automerge).toBeFalse();
    expect(secondary.prCreation).toBe('status-success');
    expect(repaired).toBeNull();
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it.each`
    reason                 | rule
    ${'test requirements'} | ${{ matchPackageNames: ['gazelle'], ignoreTests: true }}
    ${'merge schedule'}    | ${{ matchPackageNames: ['rules_cc'], automergeSchedule: ['on Tuesday'] }}
    ${'merge type'}        | ${{ matchPackageNames: ['rules_cc'], automergeType: 'branch' }}
  `(
    'declines a repair that would bypass the secondary $reason',
    async ({ rule }) => {
      config.automerge = true;
      config.packageRules = [rule];
      const branches = await makeBranches();
      const primary = branches.find((branch) => branch.depName === 'gazelle')!;

      const repaired = await primary[applyAdditionalUpdates]?.(
        candidate,
        changes,
      );

      expect(primary.automerge).toBeTrue();
      expect(repaired).toBeNull();
      expect(fs.writeLocalFile).not.toHaveBeenCalled();
    },
  );
});
