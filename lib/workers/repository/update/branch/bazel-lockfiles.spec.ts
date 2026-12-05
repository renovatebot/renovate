import { fs, partial } from '~test/util.ts';
import {
  isBazelModDepsAllowed,
  updateBazelLockfile,
} from '../../../../modules/manager/bazel-module/lockfile.ts';
import type { BranchConfig, BranchUpgradeConfig } from '../../../types.ts';
import { updateDependentBazelLockfiles } from './bazel-lockfiles.ts';

vi.mock('../../../../modules/manager/bazel-module/lockfile.ts');
vi.mock('../../../../util/fs/index.ts');

describe('workers/repository/update/branch/bazel-lockfiles', () => {
  const upgrade = partial<BranchUpgradeConfig>({
    packageFile: 'crates/foo/Cargo.toml',
    postUpdateOptions: ['bazelModDeps'],
    lockFiles: ['Cargo.lock'],
  });
  const config = partial<BranchConfig>({
    upgrades: [upgrade],
    updatedArtifacts: [
      { type: 'addition', path: 'Cargo.lock', contents: 'new lock' },
    ],
    constraints: { bazelisk: '1.25.0' },
  });

  beforeEach(() => {
    vi.mocked(isBazelModDepsAllowed).mockReturnValue(true);
  });

  it('leaves the worktree alone when the administrator has not allowed Bazel', async () => {
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('MODULE.bazel');
    fs.getSiblingFileName.mockReturnValueOnce('MODULE.bazel.lock');
    fs.localPathIsFile.mockResolvedValueOnce(true);
    vi.mocked(isBazelModDepsAllowed).mockReturnValue(false);
    await expect(updateDependentBazelLockfiles(config)).resolves.toEqual([]);
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
    expect(updateBazelLockfile).not.toHaveBeenCalled();
  });

  it('refreshes the enclosing module once with all grouped changes on disk', async () => {
    const file = {
      type: 'addition' as const,
      path: 'MODULE.bazel.lock',
      contents: 'new facts',
    };
    fs.findLocalSiblingOrParent.mockResolvedValue('MODULE.bazel');
    fs.getSiblingFileName.mockReturnValue(file.path);
    fs.localPathIsFile.mockResolvedValue(true);
    vi.mocked(updateBazelLockfile).mockResolvedValue([{ file }]);

    const result = await updateDependentBazelLockfiles({
      ...config,
      upgrades: [
        upgrade,
        upgrade,
        { ...upgrade, packageFile: 'web/package.json' },
      ],
      updatedPackageFiles: [
        {
          type: 'addition',
          path: 'web/package.json',
          contents: 'new manifest',
        },
      ],
    });

    expect(result).toEqual([{ file }]);
    expect(fs.findLocalSiblingOrParent.mock.calls).toEqual([
      ['crates/foo/Cargo.toml', 'MODULE.bazel'],
      ['web/package.json', 'MODULE.bazel'],
    ]);
    expect(fs.writeLocalFile.mock.calls).toEqual([
      ['web/package.json', 'new manifest'],
      ['Cargo.lock', 'new lock'],
    ]);
    expect(fs.writeLocalFile).toHaveBeenCalledBefore(
      vi.mocked(updateBazelLockfile),
    );
    expect(vi.mocked(updateBazelLockfile).mock.calls).toEqual([
      [file.path, 'MODULE.bazel', false, '1.25.0'],
    ]);
  });

  it('processes independent modules, keeping errors and unchanged results', async () => {
    const artifactError = { fileName: 'b/MODULE.bazel.lock', stderr: 'error' };
    fs.findLocalSiblingOrParent
      .mockResolvedValueOnce('a/MODULE.bazel')
      .mockResolvedValueOnce('b/MODULE.bazel');
    fs.getSiblingFileName
      .mockReturnValueOnce('a/MODULE.bazel.lock')
      .mockReturnValueOnce(artifactError.fileName);
    fs.localPathIsFile.mockResolvedValue(true);
    vi.mocked(updateBazelLockfile)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([{ artifactError }]);
    await expect(
      updateDependentBazelLockfiles({
        ...config,
        upgrades: [
          upgrade,
          {
            ...upgrade,
            packageFile: 'b/Cargo.toml',
            lockFiles: undefined,
            lockFile: 'b/Cargo.lock',
          },
        ],
        updatedArtifacts: [
          ...config.updatedArtifacts!,
          {
            type: 'addition',
            path: 'b/Cargo.lock',
            contents: Buffer.from('other'),
          },
        ],
      }),
    ).resolves.toEqual([{ artifactError }]);
    expect(fs.writeLocalFile).toHaveBeenCalledTimes(2);
    expect(updateBazelLockfile).toHaveBeenCalledTimes(2);
  });

  it('skips packages without a module or existing lockfile', async () => {
    fs.findLocalSiblingOrParent
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('nested/MODULE.bazel');
    fs.getSiblingFileName.mockReturnValue('nested/MODULE.bazel.lock');
    fs.localPathIsFile.mockResolvedValue(false);
    await expect(
      updateDependentBazelLockfiles({
        ...config,
        upgrades: [upgrade, { ...upgrade, packageFile: 'nested/Cargo.toml' }],
      }),
    ).resolves.toEqual([]);
    expect(fs.writeLocalFile).not.toHaveBeenCalled();
    expect(updateBazelLockfile).not.toHaveBeenCalled();
  });

  it.each([
    { skipArtifactsUpdate: true },
    { artifactErrors: [{ fileName: 'Cargo.lock' }] },
    { upgrades: [{ ...upgrade, postUpdateOptions: undefined }] },
    { upgrades: [{ ...upgrade, packageFile: undefined }] },
    { updatedArtifacts: [] },
  ])('skips disabled, failed or unchanged updates: %j', async (overrides) => {
    await expect(
      updateDependentBazelLockfiles({ ...config, ...overrides }),
    ).resolves.toEqual([]);
    expect(fs.findLocalSiblingOrParent).not.toHaveBeenCalled();
    expect(updateBazelLockfile).not.toHaveBeenCalled();
  });
});
