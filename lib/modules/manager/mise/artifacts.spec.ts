import { codeBlock } from 'common-tags';
import upath from 'upath';
import { mockDeep } from 'vitest-mock-extended';
import { envMock, mockExecAll, mockExecSequence } from '~test/exec-util.ts';
import { env, fs, git, hostRules, partial, scm } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import * as docker from '../../../util/exec/docker/index.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import type { StatusResult } from '../../../util/git/types.ts';
import * as _datasource from '../../datasource/index.ts';
import type { UpdateArtifactsConfig } from '../types.ts';
import { updateArtifacts } from './artifacts.ts';
import * as lockfile from './lockfile.ts';
import { updateLockedDependency } from './update-locked.ts';
import * as tooling from './upgradeable-tooling.ts';

const datasource = vi.mocked(_datasource);

vi.mock('../../datasource/index.ts', () => mockDeep());
vi.mock('../../../util/exec/env.ts');
vi.mock('../../../util/fs/index.ts');
vi.mock('../../../util/git/index.ts');

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  // `join` fixes Windows CI
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/renovate/cache'),
  containerbaseDir: upath.join('/tmp/renovate/cache/containerbase'),
  binarySource: 'global',
  allowedUnsafeExecutions: ['mise'],
};

process.env.CONTAINERBASE = 'true';

const config: UpdateArtifactsConfig = {};
const lockMaintenanceConfig = { ...config, isLockFileMaintenance: true };
const trustCmd = 'mise trust mise.toml';
const updateToolCmd = 'mise lock node';
const trustLocalCmd = 'mise trust mise.local.toml';
const trustEnvCmd = 'mise trust mise.test.toml';
const trustEnvLocalCmd = 'mise trust mise.test.local.toml';
const trustSubdirCmd = 'mise trust mise.toml';
const updateMultipleToolsCmd = 'mise lock node python';
const lockfileMaintenanceCmd = 'mise lock';
const miseVersionCmd = 'mise version';
// `mise version` output for a release that supports safe mode / `mise lock --bump`
const safeMiseVersionOutput = {
  stdout: '2026.7.12 linux-x64 (2026-07-23)',
  stderr: '',
};

describe('modules/manager/mise/artifacts', () => {
  beforeEach(() => {
    env.getChildProcessEnv.mockReturnValue({
      ...envMock.basic,
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US',
    });
    GlobalConfig.set(adminConfig);
    docker.resetPrefetchedImages();
    scm.getFileList.mockResolvedValue([]);
    git.getRepoStatus.mockResolvedValue(
      partial<StatusResult>({ modified: [], not_added: [], deleted: [] }),
    );
  });

  it('returns null if lock file does not exist', async () => {
    fs.readLocalFile.mockResolvedValueOnce(null);
    const execSnapshots = mockExecAll();
    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [],
      newPackageFileContent: '',
      config,
    });

    expect(res).toBeNull();
    expect(execSnapshots).toEqual([]);
  });

  it('returns null when mise is not allowlisted and version cannot be determined', async () => {
    GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
    fs.readLocalFile.mockResolvedValueOnce('existing content');
    // default mock returns empty stdout, so the version probe cannot parse a version
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toBeNull();
    expect(execSnapshots).toMatchObject([{ cmd: miseVersionCmd }]);
  });

  it('runs mise lock with MISE_SAFE when a safe-mode mise version is detected and not allowlisted', async () => {
    GlobalConfig.set({
      ...adminConfig,
      binarySource: 'install',
      allowedUnsafeExecutions: [],
    });
    datasource.getPkgReleases.mockResolvedValue({
      releases: [{ version: '1.0.0' }],
    });
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll(safeMiseVersionOutput);

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'mise.lock',
          type: 'addition',
        },
      },
    ]);
    // safe mode does not require trust, so `mise trust` is not run
    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 1.0.0' },
      { cmd: miseVersionCmd },
      { cmd: 'install-tool mise 1.0.0' },
      {
        cmd: updateToolCmd,
        options: {
          env: expect.objectContaining({ MISE_SAFE: '1' }),
        },
      },
    ]);
  });

  it('installs python and uv before running mise lock in safe mode', async () => {
    GlobalConfig.set({
      ...adminConfig,
      binarySource: 'install',
      allowedUnsafeExecutions: [],
    });
    datasource.getPkgReleases.mockResolvedValue({
      releases: [{ version: '1.0.0' }],
    });
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll(safeMiseVersionOutput);

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'pipx:ansible-lint' }],
      newPackageFileContent: '[tools]\n"pipx:ansible-lint" = "26.11.0"\n',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 1.0.0' },
      { cmd: miseVersionCmd },
      { cmd: 'install-tool mise 1.0.0' },
      { cmd: 'install-tool python 1.0.0' },
      { cmd: 'install-tool uv 1.0.0' },
      {
        cmd: 'mise lock pipx:ansible-lint',
        options: {
          env: expect.objectContaining({ MISE_SAFE: '1' }),
        },
      },
    ]);
  });

  describe('Python resolver tools', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each`
      depName                | toolName               | backend                   | expected | maintenance
      ${'pipx:ansible-lint'} | ${'node'}              | ${'core:node'}            | ${true}  | ${false}
      ${'pypi:ansible-lint'} | ${'node'}              | ${'core:node'}            | ${true}  | ${false}
      ${'node'}              | ${'pipx:ansible-lint'} | ${undefined}              | ${true}  | ${false}
      ${'node'}              | ${'pypi:ansible-lint'} | ${undefined}              | ${true}  | ${false}
      ${'node'}              | ${'ansible-lint'}      | ${'pipx:ansible-lint'}    | ${true}  | ${false}
      ${'node'}              | ${'ansible-lint'}      | ${'pypi:ansible-lint'}    | ${true}  | ${false}
      ${'ansible'}           | ${'node'}              | ${'core:node'}            | ${true}  | ${false}
      ${'pipx-tool'}         | ${'node'}              | ${'core:node'}            | ${true}  | ${false}
      ${'ansible'}           | ${'ansible'}           | ${'aqua:example/ansible'} | ${false} | ${false}
      ${'aqua:test/tool'}    | ${'node'}              | ${'core:node'}            | ${false} | ${false}
      ${'node'}              | ${'node'}              | ${'core:node'}            | ${false} | ${false}
      ${'unknown-tool'}      | ${'node'}              | ${undefined}              | ${false} | ${false}
      ${undefined}           | ${'node'}              | ${'core:node'}            | ${false} | ${true}
      ${undefined}           | ${'ansible-lint'}      | ${'pipx:ansible-lint'}    | ${true}  | ${true}
      ${' '}                 | ${'node'}              | ${'core:node'}            | ${false} | ${false}
    `(
      'provisions Python tools: $expected for $depName and $toolName/$backend',
      async ({ depName, toolName, backend, expected, maintenance }) => {
        GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
        datasource.getPkgReleases.mockResolvedValue({
          releases: [{ version: '1.0.0' }],
        });
        if (depName === 'pipx-tool') {
          vi.spyOn(tooling, 'getOrderedMiseRegistryBackends').mockReturnValue({
            pipx: 'test-package',
          });
        }
        const lockFile = codeBlock`
          [[tools."${toolName}"]]
          version = "1.0.0"
          ${backend ? `backend = "${backend}"` : ''}
        `;
        fs.readLocalFile.mockResolvedValue(lockFile);
        const execSnapshots = mockExecAll();

        await updateArtifacts({
          packageFileName: 'mise.toml',
          updatedDeps: depName ? [{ depName }] : [],
          newPackageFileContent: '[tools]\n',
          config: { isLockFileMaintenance: maintenance },
        });

        const pythonCommands = execSnapshots
          .map(({ cmd }) => cmd)
          .filter(
            (cmd) =>
              cmd.startsWith('install-tool python ') ||
              cmd.startsWith('install-tool uv '),
          );
        expect(pythonCommands).toEqual(
          expected
            ? ['install-tool python 1.0.0', 'install-tool uv 1.0.0']
            : [],
        );
      },
    );
  });

  it('updates the root lock file of a monorepo from the project directory', async () => {
    GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
    fs.localPathExists.mockImplementation((path) =>
      Promise.resolve(path === 'mise.toml'),
    );
    const lockFiles = [
      'existing content',
      `[[tools.node]]\nversion = "24.16.0"\n`,
    ];
    fs.readLocalFile.mockImplementation((path) =>
      Promise.resolve(
        path === 'mise.toml'
          ? 'monorepo_root = true\n[monorepo]\nlockfile = true'
          : (lockFiles.shift() ?? null),
      ),
    );
    const execSnapshots = mockExecAll(safeMiseVersionOutput);

    const res = await updateArtifacts({
      packageFileName: 'app/mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'mise.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: miseVersionCmd },
      {
        cmd: updateToolCmd,
        options: { cwd: upath.join(adminConfig.localDir!, 'app') },
      },
    ]);
    expect(git.getRepoStatus).toHaveBeenCalledWith('.mise/locks');
  });

  it('trusts the monorepo root config before updating its lock file', async () => {
    fs.localPathExists.mockImplementation((path) =>
      Promise.resolve(path === 'mise.toml'),
    );
    const lockFiles = ['existing content', 'new content'];
    fs.readLocalFile.mockImplementation((path) =>
      Promise.resolve(
        path === 'mise.toml'
          ? 'monorepo_root = true\n[monorepo]\nlockfile = true'
          : (lockFiles.shift() ?? null),
      ),
    );
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'apps/web/mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: { contents: 'new content', path: 'mise.lock', type: 'addition' },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'mise trust mise.toml' },
      { cmd: 'mise trust ../../mise.toml' },
      { cmd: updateToolCmd },
    ]);
  });

  it('returns null when mise is not allowlisted and the detected version predates safe mode', async () => {
    GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
    fs.readLocalFile.mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll({
      stdout: '2026.7.11 linux-x64 (2026-07-20)',
      stderr: '',
    });

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toBeNull();
    expect(execSnapshots).toMatchObject([{ cmd: miseVersionCmd }]);
  });

  it('falls back to conservative behavior when the version probe throws', async () => {
    GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
    fs.readLocalFile.mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecSequence([new Error('mise not found')]);

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    // an unparseable/failed probe means safe mode cannot be guaranteed, so the
    // allowlist is still required and locking is skipped
    expect(res).toBeNull();
    expect(execSnapshots).toMatchObject([{ cmd: miseVersionCmd }]);
  });

  it('does not set MISE_SAFE or probe the version on the allowlisted path', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      {
        cmd: updateToolCmd,
        options: {
          env: expect.not.objectContaining({ MISE_SAFE: '1' }),
        },
      },
    ]);
  });

  it('returns null if lock file unchanged after exec', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toBeNull();
    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: updateToolCmd },
    ]);
  });

  it('returns updated lock file on success', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'mise.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: updateToolCmd },
    ]);
  });

  it('returns the sidecars written by mise lock', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(
        `[[tools.prettier]]\nversion = "3.9.9"\naube = { path = ".mise/locks/prettier/3.9.9", digest = "sha256:abc" }\n`,
      )
      .mockResolvedValueOnce('modified uv.lock')
      .mockResolvedValueOnce('new package.json')
      .mockResolvedValueOnce('new aube-lock.yaml');
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: ['.mise/locks/pipx-black/26.5.1/uv.lock'],
        not_added: [
          '.mise/locks/prettier/3.9.9/package.json',
          '.mise/locks/prettier/3.9.9/aube-lock.yaml',
        ],
        deleted: [
          '.mise/locks/prettier/3.9.8/package.json',
          '.mise/locks/prettier/3.9.8/aube-lock.yaml',
        ],
      }),
    );
    mockExecAll(safeMiseVersionOutput);

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [],
      newPackageFileContent: '',
      config: lockMaintenanceConfig,
    });

    expect(git.getRepoStatus).toHaveBeenCalledWith('.mise/locks');
    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "3.9.9"'),
          path: 'mise.lock',
          type: 'addition',
        },
      },
      {
        file: {
          contents: 'modified uv.lock',
          path: '.mise/locks/pipx-black/26.5.1/uv.lock',
          type: 'addition',
        },
      },
      {
        file: {
          contents: 'new package.json',
          path: '.mise/locks/prettier/3.9.9/package.json',
          type: 'addition',
        },
      },
      {
        file: {
          contents: 'new aube-lock.yaml',
          path: '.mise/locks/prettier/3.9.9/aube-lock.yaml',
          type: 'addition',
        },
      },
      {
        file: {
          path: '.mise/locks/prettier/3.9.8/package.json',
          type: 'deletion',
        },
      },
      {
        file: {
          path: '.mise/locks/prettier/3.9.8/aube-lock.yaml',
          type: 'deletion',
        },
      },
    ]);
  });

  it('returns restored sidecars when the lock file is unchanged', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('restored uv.lock');
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: [],
        not_added: ['subdir/.mise/locks/pipx-black/26.5.1/uv.lock'],
        deleted: [],
      }),
    );
    mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'subdir/mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(git.getRepoStatus).toHaveBeenCalledWith('subdir/.mise/locks');
    expect(res).toEqual([
      {
        file: {
          contents: 'restored uv.lock',
          path: 'subdir/.mise/locks/pipx-black/26.5.1/uv.lock',
          type: 'addition',
        },
      },
    ]);
  });

  it('refreshes metadata from the updated in-memory lockfile', async () => {
    const originalLockFile =
      '[[tools.node]]\nversion = "20.0.0"\nplatforms = { linux = { checksum = "old" } }\n';
    const updatedLockFile =
      '[[tools.node]]\nversion = "22.0.0"\nplatforms = { linux = { checksum = "new" } }\n';
    const refreshedLockFile =
      '[[tools.node]]\nversion = "22.0.0"\nplatforms = { linux = { checksum = "refreshed" } }\n';
    fs.readLocalFile
      .mockResolvedValueOnce(originalLockFile)
      .mockResolvedValueOnce(refreshedLockFile);
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '[tools]\nnode = "22"\n',
      newLockFileContent: updatedLockFile,
      config,
    });

    expect(fs.writeLocalFile).toHaveBeenCalledWith(
      'mise.lock',
      updatedLockFile,
    );
    expect(res).toEqual([
      {
        file: {
          type: 'addition',
          path: 'mise.lock',
          contents: expect.stringContaining('checksum = "refreshed"'),
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: updateToolCmd },
    ]);
  });

  it('includes generated sidecars in targeted artifact updates', async () => {
    const updatedLockFile =
      '[[tools."npm:renovate"]]\nversion = "44.134.1"\naube = { path = ".mise/locks/npm-renovate/44.134.1~aa673d8d", digest = "sha256:new" }\n';
    fs.readLocalFile
      .mockResolvedValueOnce('original lockfile')
      .mockResolvedValueOnce(updatedLockFile)
      .mockResolvedValueOnce('updated generated package manifest');
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: ['.mise/locks/npm-renovate/44.134.1~aa673d8d/package.json'],
        not_added: [],
        deleted: [],
      }),
    );
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'npm:renovate' }],
      newPackageFileContent: '[tools]\n"npm:renovate" = "44.134.1"\n',
      newLockFileContent: updatedLockFile,
      config,
    });

    expect(res).toEqual([
      {
        file: {
          type: 'addition',
          path: 'mise.lock',
          contents: updatedLockFile,
        },
      },
      {
        file: {
          type: 'addition',
          path: '.mise/locks/npm-renovate/44.134.1~aa673d8d/package.json',
          contents: 'updated generated package manifest',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: 'mise lock npm:renovate' },
    ]);
    expect(fs.writeLocalFile).toHaveBeenCalledWith(
      'mise.lock',
      updatedLockFile,
    );
  });

  it('returns regenerated content that matches the in-memory update', async () => {
    const originalLockFile = '[[tools.node]]\nversion = "20.0.0"\n';
    const updatedLockFile = '[[tools.node]]\nversion = "22.0.0"\n';
    fs.readLocalFile
      .mockResolvedValueOnce(originalLockFile)
      .mockResolvedValueOnce(updatedLockFile);
    mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '[tools]\nnode = "22"\n',
      newLockFileContent: updatedLockFile,
      config,
    });

    expect(res).toEqual([
      {
        file: {
          type: 'addition',
          path: 'mise.lock',
          contents: updatedLockFile,
        },
      },
    ]);
  });

  it('returns artifactError on exec failure with the error output', async () => {
    fs.readLocalFile.mockResolvedValueOnce('existing content');
    const error = new Error('exec error');
    (error as any).stdout = 'stdout output';
    (error as any).stderr = 'stderr output';
    const execSnapshots = mockExecSequence([error]);

    const res = await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        artifactError: {
          fileName: 'mise.lock',
          stderr: 'stderr output',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([{ cmd: trustCmd }]);
  });

  it('rethrows TEMPORARY_ERROR', async () => {
    fs.readLocalFile.mockResolvedValueOnce('existing content');
    mockExecSequence([new Error(TEMPORARY_ERROR)]);

    await expect(
      updateArtifacts({
        packageFileName: 'mise.toml',
        updatedDeps: [{ depName: 'node' }],
        newPackageFileContent: '',
        config,
      }),
    ).rejects.toThrow(TEMPORARY_ERROR);
  });

  it('runs mise lock for lockFileMaintenance', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config: lockMaintenanceConfig,
    });

    // Fall back to plain lock when the mise version cannot be detected.
    expect(execSnapshots).toMatchObject([
      { cmd: miseVersionCmd },
      { cmd: trustCmd },
      { cmd: lockfileMaintenanceCmd },
    ]);
  });

  it('runs mise lock --bump for lockFileMaintenance when mise supports it', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll(safeMiseVersionOutput);

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config: lockMaintenanceConfig,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: miseVersionCmd },
      { cmd: trustCmd },
      { cmd: 'mise lock --bump' },
    ]);
  });

  it('runs mise lock <tools> for targeted updates', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }, { depName: 'python' }],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: updateMultipleToolsCmd },
    ]);
  });

  it('looks up latest versions for tool versions before `mise lock`, if not set', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });

    for (const version of ['1.2.3', '2.3.4', '3.4.5', '4.5.6', '5.6.7']) {
      datasource.getPkgReleases.mockResolvedValueOnce({
        releases: [{ version: version }],
      });
    }

    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config: {
        // no constraints
      },
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 1.2.3' },
      { cmd: 'install-tool node 2.3.4' },
      { cmd: 'install-tool npm 3.4.5' },
      { cmd: 'install-tool golang 4.5.6' },
      { cmd: 'install-tool ruby 5.6.7' },
      { cmd: trustCmd },
      { cmd: updateToolCmd },
    ]);
  });

  it('installs python and uv before locking a pipx tool update', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    datasource.getPkgReleases.mockResolvedValue({
      releases: [{ version: '1.0.0' }],
    });
    fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        lockfile_version = 3
        [[tools."pipx:ansible-lint"]]
        version = "26.10.1"
        backend = "pipx:ansible-lint"
      `).mockResolvedValueOnce(codeBlock`
        lockfile_version = 3
        [[tools."pipx:ansible-lint"]]
        version = "26.11.0"
        backend = "pipx:ansible-lint"
      `);
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'pipx:ansible-lint' }],
      newPackageFileContent: codeBlock`
        [tools]
        uv = "0.13.7"
        "pipx:ansible-lint" = { version = "26.11.0", python = "3.14" }
      `,
      config: { constraints: { uv: '0.13.7' } },
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 1.0.0' },
      { cmd: 'install-tool node 1.0.0' },
      { cmd: 'install-tool npm 1.0.0' },
      { cmd: 'install-tool golang 1.0.0' },
      { cmd: 'install-tool ruby 1.0.0' },
      { cmd: 'install-tool python 1.0.0' },
      { cmd: 'install-tool uv 0.13.7' },
      { cmd: trustCmd },
      { cmd: 'mise lock pipx:ansible-lint' },
    ]);
  });

  it('uses constraints to specify tool versions before `mise lock`, if set', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'pipx:ansible-lint' }],
      newPackageFileContent: '',
      config: {
        constraints: {
          mise: '2026.6.12',
          node: '24.16.0',
          npm: '11.4.2',
          go: '1.24.4',
          ruby: '3.4.3',
          python: '3.14.10',
          uv: '0.13.7',
        },
      },
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 2026.6.12' },
      { cmd: 'install-tool node 24.16.0' },
      { cmd: 'install-tool npm 11.4.2' },
      { cmd: 'install-tool golang 1.24.4' },
      { cmd: 'install-tool ruby 3.4.3' },
      { cmd: 'install-tool python 3.14.10' },
      { cmd: 'install-tool uv 0.13.7' },
      { cmd: trustCmd },
      { cmd: 'mise lock pipx:ansible-lint' },
    ]);
  });

  it('falls back to the extracted constraints', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'pipx:ansible-lint' }],
      newPackageFileContent: '',
      config: {
        extractedConstraints: {
          mise: '2026.6.12',
          node: '24.16.0',
          npm: '11.4.2',
          go: '1.24.4',
          ruby: '3.4.3',
          python: '3.14.10',
          uv: '0.13.7',
        },
      },
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool mise 2026.6.12' },
      { cmd: 'install-tool node 24.16.0' },
      { cmd: 'install-tool npm 11.4.2' },
      { cmd: 'install-tool golang 1.24.4' },
      { cmd: 'install-tool ruby 3.4.3' },
      { cmd: 'install-tool python 3.14.10' },
      { cmd: 'install-tool uv 0.13.7' },
      { cmd: trustCmd },
      { cmd: 'mise lock pipx:ansible-lint' },
    ]);
  });

  it.each`
    depName                              | oldVersion    | newVersion    | newPackageFileContent
    ${'npm:renovate'}                    | ${'43.220.0'} | ${'43.233.3'} | ${`[tools]\n"npm:renovate" = "43.233.3"\n`}
    ${'go:github.com/DarthSim/hivemind'} | ${'1.0.0'}    | ${'1.1.0'}    | ${`[tools]\n"go:github.com/DarthSim/hivemind" = { version = "1.1.0", install_env = { GOPROXY = "direct" } }\n`}
    ${'gem:rubocop'}                     | ${'1.75.0'}   | ${'1.76.0'}   | ${`[tools]\n"gem:rubocop" = "1.76.0"\n`}
  `(
    'updates mise.lock for $depName with dynamic installs and no constraints',
    async ({ depName, oldVersion, newVersion, newPackageFileContent }) => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
      datasource.getPkgReleases.mockResolvedValue({
        releases: [{ version: '1.0.0' }],
      });
      const oldLockFileContent = `[[tools."${depName}"]]\nversion = "${oldVersion}"\nbackend = "${depName}"\n`;
      const newLockFileContent = `[[tools."${depName}"]]\nversion = "${newVersion}"\nbackend = "${depName}"\n`;
      fs.readLocalFile
        .mockResolvedValueOnce(oldLockFileContent)
        .mockResolvedValueOnce(newLockFileContent);
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'mise.toml',
        updatedDeps: [{ depName }],
        newPackageFileContent,
        config,
      });

      expect(res).toEqual([
        {
          file: {
            type: 'addition',
            path: 'mise.lock',
            contents: newLockFileContent,
          },
        },
      ]);
      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool mise 1.0.0' },
        { cmd: 'install-tool node 1.0.0' },
        { cmd: 'install-tool npm 1.0.0' },
        { cmd: 'install-tool golang 1.0.0' },
        { cmd: 'install-tool ruby 1.0.0' },
        { cmd: trustCmd },
        { cmd: `mise lock ${depName}` },
      ]);
    },
  );

  it('injects GITHUB_TOKEN when host rule found', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();
    hostRules.add({
      hostType: 'github',
      matchHost: 'https://api.github.com/',
      token: 'github-token',
    });

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      {
        cmd: updateToolCmd,
        options: {
          cwd: '/tmp/github/some/repo',
          env: expect.objectContaining({
            GITHUB_TOKEN: 'github-token',
          }),
        },
      },
    ]);
  });

  it('handles empty updatedDeps with fallback to full lock', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: lockfileMaintenanceCmd },
    ]);
  });

  it('handles environment-specific lock files', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.test.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'mise.test.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustEnvCmd },
      {
        cmd: updateToolCmd,
        options: {
          env: expect.objectContaining({
            MISE_ENV: 'test',
          }),
        },
      },
    ]);
  });

  it('uses --local flag for local config files', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'mise.local.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'mise.local.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustLocalCmd },
      { cmd: 'mise lock --local node' },
    ]);
  });

  it('uses --local flag and MISE_ENV for env-specific local config files', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.test.local.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustEnvLocalCmd },
      {
        cmd: 'mise lock --local node',
        options: {
          env: expect.objectContaining({
            MISE_ENV: 'test',
          }),
        },
      },
    ]);
  });

  it('uses --local flag for lock file maintenance on local config', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.local.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config: lockMaintenanceConfig,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: miseVersionCmd },
      { cmd: trustLocalCmd },
      { cmd: 'mise lock --local' },
    ]);
  });

  it('prevents command injection', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce('existing content');
    const execSnapshots = mockExecAll();

    await updateArtifacts({
      packageFileName: 'mise.toml',
      updatedDeps: [{ depName: '|| date; echo ' }, { depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: trustCmd },
      { cmd: "mise lock '|| date; echo ' node" },
    ]);
  });

  it('handles subdirectory package files', async () => {
    fs.readLocalFile
      .mockResolvedValueOnce('existing content')
      .mockResolvedValueOnce(`[[tools.node]]\nversion = "24.16.0"\n`);
    const execSnapshots = mockExecAll();

    const res = await updateArtifacts({
      packageFileName: 'subdir/mise.toml',
      updatedDeps: [{ depName: 'node' }],
      newPackageFileContent: '',
      config,
    });

    expect(res).toEqual([
      {
        file: {
          contents: expect.stringContaining('version = "24.16.0"'),
          path: 'subdir/mise.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: trustSubdirCmd },
      {
        cmd: updateToolCmd,
        options: {
          cwd: '/tmp/github/some/repo/subdir',
        },
      },
    ]);
  });

  describe('local includes', () => {
    const updatedLockFile = `[[tools.jq]]\nversion = "1.8.2"\n`;

    /**
     * Mocks the repository files. A lock file reads as its existing content
     * first, and as `updatedLockFile` after that, as if `mise lock` ran.
     */
    function mockRepository(
      configFiles: Record<string, string>,
      lockFiles: string[],
    ): void {
      scm.getFileList.mockResolvedValue([
        ...Object.keys(configFiles),
        ...lockFiles,
      ]);
      const readLockFiles = new Set<string>();
      fs.readLocalFile.mockImplementation((file: string) => {
        if (lockFiles.includes(file)) {
          const content = readLockFiles.has(file)
            ? updatedLockFile
            : 'existing content';
          readLockFiles.add(file);
          return Promise.resolve(content);
        }
        return Promise.resolve(configFiles[file] ?? null);
      });
    }

    function lockFileAddition(path: string) {
      return { file: { contents: updatedLockFile, path, type: 'addition' } };
    }

    it('updates the lock files of the config files which include the package file', async () => {
      mockRepository(
        {
          'project/mise.toml': 'include = ["../tools/shared.toml"]',
          'tools/shared.toml': '[tools]\njq = "1.7.1"',
        },
        ['project/mise.lock'],
      );
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '[tools]\njq = "1.8.2"\n',
        config,
      });

      expect(res).toEqual([lockFileAddition('project/mise.lock')]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(
        'tools/shared.toml',
        '[tools]\njq = "1.8.2"\n',
      );
      expect(execSnapshots).toMatchObject([
        {
          cmd: trustCmd,
          options: { cwd: '/tmp/github/some/repo/project' },
        },
        {
          cmd: 'mise lock jq',
          options: { cwd: '/tmp/github/some/repo/project' },
        },
      ]);
    });

    it('installs python and uv when the lock file of an including config file locks Python tools', async () => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
      datasource.getPkgReleases.mockResolvedValue({
        releases: [{ version: '1.0.0' }],
      });
      const files: Record<string, string> = {
        'project/mise.toml': 'include = ["../tools/shared.toml"]',
        'project/mise.lock': `[[tools."pypi:black"]]\nversion = "24.10.0"\n`,
        'tools/shared.toml': '[tools]\njq = "1.7.1"',
      };
      scm.getFileList.mockResolvedValue(Object.keys(files));
      fs.readLocalFile.mockImplementation((file: string) =>
        Promise.resolve(files[file] ?? null),
      );
      const execSnapshots = mockExecAll();

      await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '[tools]\njq = "1.8.2"\n',
        config,
      });

      expect(execSnapshots.map(({ cmd }) => cmd)).toEqual(
        expect.arrayContaining([
          'install-tool python 1.0.0',
          'install-tool uv 1.0.0',
          'mise lock jq',
        ]),
      );
    });

    it('updates a monorepo root lock file from the including config file', async () => {
      mockRepository(
        {
          'mise.toml': 'monorepo_root = true\n[monorepo]\nlockfile = true',
          'apps/web/mise.toml': 'include = ["../../tools/shared.toml"]',
          'tools/shared.toml': '[tools]\njq = "1.7.1"',
        },
        [],
      );
      const lockFiles = [
        'existing content',
        'existing content',
        updatedLockFile,
      ];
      const readConfigFile = fs.readLocalFile.getMockImplementation()!;
      fs.readLocalFile.mockImplementation((path: string) =>
        path === 'mise.lock'
          ? Promise.resolve(lockFiles.shift() ?? null)
          : readConfigFile(path, 'utf8'),
      );
      fs.localPathExists.mockImplementation((path) =>
        Promise.resolve(path === 'mise.toml'),
      );
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '[tools]\njq = "1.8.2"\n',
        newLockFileContent: 'new lock content',
        config,
      });

      expect(res).toEqual([lockFileAddition('mise.lock')]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(
        'mise.lock',
        'new lock content',
      );
      expect(execSnapshots).toMatchObject([
        {
          cmd: 'mise trust mise.toml',
          options: { cwd: '/tmp/github/some/repo/apps/web' },
        },
        {
          cmd: 'mise trust ../../mise.toml',
          options: { cwd: '/tmp/github/some/repo/apps/web' },
        },
        {
          cmd: 'mise lock jq',
          options: { cwd: '/tmp/github/some/repo/apps/web' },
        },
      ]);
    });

    it('updates the own lock file and each lock file of an including config file once', async () => {
      mockRepository(
        {
          'a/.config/mise/conf.d/one.toml':
            'include = ["../../../../tools/mise.toml"]',
          'a/.config/mise/conf.d/two.toml':
            'include = ["../../../../tools/mise.toml"]',
          'b/mise.toml': 'include = ["../tools/mise.toml"]',
          'c/mise.toml': 'include = ["other.toml"]',
          'tools/mise.toml': '[tools]\njq = "1.7.1"',
        },
        ['tools/mise.lock', 'a/.config/mise/mise.lock'],
      );
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/mise.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '',
        config,
      });

      // b/mise.toml has no lock file
      expect(res).toEqual([
        lockFileAddition('tools/mise.lock'),
        lockFileAddition('a/.config/mise/mise.lock'),
      ]);
      expect(execSnapshots).toMatchObject([
        { cmd: trustCmd, options: { cwd: '/tmp/github/some/repo/tools' } },
        {
          cmd: 'mise lock jq',
          options: { cwd: '/tmp/github/some/repo/tools' },
        },
        {
          cmd: 'mise trust one.toml',
          options: { cwd: '/tmp/github/some/repo/a/.config/mise/conf.d' },
        },
        {
          cmd: 'mise lock jq',
          options: { cwd: '/tmp/github/some/repo/a/.config/mise/conf.d' },
        },
      ]);
    });

    it('uses the lock flags of the including config file', async () => {
      mockRepository(
        { 'mise.test.local.toml': 'include = ["tools/shared.toml"]' },
        ['mise.test.local.lock'],
      );
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '',
        config,
      });

      expect(res).toEqual([lockFileAddition('mise.test.local.lock')]);
      expect(execSnapshots).toMatchObject([
        { cmd: trustEnvLocalCmd },
        {
          cmd: 'mise lock --local jq',
          options: { env: expect.objectContaining({ MISE_ENV: 'test' }) },
        },
      ]);
    });

    it('returns an artifact error for an including config file whose lock fails', async () => {
      mockRepository({ 'mise.toml': 'include = ["tools/shared.toml"]' }, [
        'mise.lock',
      ]);
      mockExecSequence([
        new ExecError('exec error', {
          cmd: 'mise lock jq',
          stdout: '',
          stderr: 'mise lock failed',
          options: {},
        }),
      ]);

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '',
        config,
      });

      expect(res).toEqual([
        {
          artifactError: {
            fileName: 'mise.lock',
            stderr: 'mise lock failed',
          },
        },
      ]);
    });

    it('returns each sidecar once when sidecar directories are nested', async () => {
      mockRepository(
        {
          'mise.toml': 'include = ["tools/shared.toml"]',
          'mise.test.toml': 'include = ["tools/shared.toml"]',
          '.mise/locks/mise.test/npm-prettier/3.9.9/package.json':
            'new package.json',
        },
        ['mise.lock', 'mise.test.lock'],
      );
      git.getRepoStatus.mockResolvedValue(
        partial<StatusResult>({
          modified: [],
          not_added: ['.mise/locks/mise.test/npm-prettier/3.9.9/package.json'],
          deleted: [],
        }),
      );
      mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'npm:prettier' }],
        newPackageFileContent: '',
        config,
      });

      expect(git.getRepoStatus).toHaveBeenCalledWith('.mise/locks');
      expect(git.getRepoStatus).toHaveBeenCalledWith('.mise/locks/mise.test');
      expect(res).toEqual([
        lockFileAddition('mise.lock'),
        lockFileAddition('mise.test.lock'),
        {
          file: {
            contents: 'new package.json',
            path: '.mise/locks/mise.test/npm-prettier/3.9.9/package.json',
            type: 'addition',
          },
        },
      ]);
    });

    it('does not look for including config files in safe mode', async () => {
      GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
      mockRepository({ 'mise.toml': 'include = ["tools/shared.toml"]' }, [
        'mise.lock',
      ]);
      const execSnapshots = mockExecAll(safeMiseVersionOutput);

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [{ depName: 'jq' }],
        newPackageFileContent: '',
        config,
      });

      expect(res).toBeNull();
      expect(scm.getFileList).not.toHaveBeenCalled();
      expect(execSnapshots).toEqual([]);
    });

    it('does not look for including config files for lock file maintenance', async () => {
      fs.readLocalFile.mockResolvedValueOnce(null);
      const execSnapshots = mockExecAll();

      const res = await updateArtifacts({
        packageFileName: 'tools/shared.toml',
        updatedDeps: [],
        newPackageFileContent: '',
        config: lockMaintenanceConfig,
      });

      expect(res).toBeNull();
      expect(scm.getFileList).not.toHaveBeenCalled();
      expect(execSnapshots).toEqual([]);
    });
  });

  describe('updateLockedDependency', () => {
    const lockFileContent = `
[[tools.node]]
version = "20.11.0"
backend = "core:node"

[[tools.python]]
version = "3.10.17"
`;

    it('returns already-updated when version matches', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'already-updated' });
    });

    it('returns already-updated for tool with backend prefix', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'core:node',
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'already-updated' });
    });

    it('updates the lockfile when version changes', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '22.0.0',
      });

      expect(res).toMatchObject({
        status: 'updated',
        files: {
          'mise.lock': expect.stringContaining('version = "22.0.0"'),
        },
      });
    });

    it('keeps the package file in the update set for artifact refresh', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        packageFileContent: '[[tools.node]]\nversion = "22"\n',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '22.0.0',
      });

      expect(res).toMatchObject({
        status: 'updated',
        files: {
          'mise.toml': '[[tools.node]]\nversion = "22"\n',
          'mise.lock': expect.stringContaining('version = "22.0.0"'),
        },
      });
    });

    it('does not add a null package file to the update set', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        packageFileContent: null as never,
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '22.0.0',
      });

      expect(res).toMatchObject({
        status: 'updated',
        files: {
          'mise.lock': expect.stringContaining('version = "22.0.0"'),
        },
      });
      expect(res.files).not.toHaveProperty('mise.toml');
    });

    it('preserves a vendor prefix in the lockfile version', () => {
      const javaLockFileContent = `
[[tools.java]]
version = 'temurin-25.0.3+9.0.LTS'
backend = 'core:java'
`;

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: javaLockFileContent,
        depName: 'java',
        currentVersion: '25.0.3+9.0.LTS',
        newVersion: '25.0.4+8.0.LTS',
      });

      expect(res).toMatchObject({
        status: 'updated',
        files: {
          'mise.lock': expect.stringContaining(
            "version = 'temurin-25.0.4+8.0.LTS'",
          ),
        },
      });
    });

    it('supports quoted version keys and ignores other nested keys', () => {
      const quotedKeyLockFileContent = `
[[tools.node]]
foo.bar = "ignored"
"version" = "20.11.0"
`;

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: quotedKeyLockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.12.0',
      });

      expect(res).toMatchObject({
        status: 'updated',
        files: {
          'mise.lock': expect.stringContaining('"version" = "20.12.0"'),
        },
      });
    });

    it('returns unsupported when tool not in lock file', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'ruby',
        currentVersion: '3.2.0',
        newVersion: '3.3.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when no lock file content', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: undefined,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported for invalid lock file content', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: 'invalid toml {{{',
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when the lockfile schema is invalid', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: 'foo = "bar"',
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.12.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when the lock entry has no array-table AST node', () => {
      const inlineLockFileContent = `
tools = { node = [{ version = "20.11.0" }] }
`;

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent: inlineLockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.12.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when depName is undefined', () => {
      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: undefined as never,
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when the lock entry lookup cannot be resolved', () => {
      vi.spyOn(lockfile, 'getLockedVersion').mockReturnValueOnce('20.11.0');

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'ruby',
        currentVersion: '3.2.0',
        newVersion: '3.3.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns unsupported when a prefixed lock entry has no short-name match', () => {
      vi.spyOn(lockfile, 'getLockedVersion').mockReturnValueOnce('20.11.0');

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'core:ruby',
        currentVersion: '3.2.0',
        newVersion: '3.3.0',
      });

      expect(res).toEqual({ status: 'unsupported' });
    });

    it('returns update-failed in case of errors', () => {
      vi.spyOn(lockfile, 'getLockedTool').mockImplementationOnce(() => {
        throw new Error('unexpected error');
      });

      const res = updateLockedDependency({
        packageFile: 'mise.toml',
        lockFile: 'mise.lock',
        lockFileContent,
        depName: 'node',
        currentVersion: '20.10.0',
        newVersion: '20.11.0',
      });

      expect(res).toEqual({ status: 'update-failed' });
    });
  });
});
