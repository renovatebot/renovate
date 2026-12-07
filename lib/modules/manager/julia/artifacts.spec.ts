import { mockDeep } from 'vitest-mock-extended';
import { type ExecSnapshots, exec, mockExecAll } from '~test/exec-util.ts';
import { hostRules } from '~test/host-rules.ts';
import { fs, logger } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import { getPkgReleases } from '../../datasource/index.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './index.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../../datasource/index.ts', () => mockDeep());

const juliaCommand =
  'julia --startup-file=no --history-file=no --project=. -e ';

/** Mocks `exec`, without juliaup installed. */
function mockExec(): ExecSnapshots {
  const execSnapshots = mockExecAll();
  exec.mockRejectedValueOnce(new Error('spawn juliaup ENOENT'));
  return execSnapshots;
}

describe('modules/manager/julia/artifacts', () => {
  describe('updateArtifacts()', () => {
    let updateArtifact: UpdateArtifact;
    // The manifests' contents, in the order the manager reads them.
    let manifestContents: (string | null)[];

    beforeEach(() => {
      manifestContents = [];
      fs.readLocalFile.mockImplementation(() =>
        Promise.resolve(manifestContents.shift() ?? null),
      );
      GlobalConfig.set({ localDir: '', binarySource: 'global' });
      fs.ensureCacheDir.mockResolvedValue('/cache/julia');
      fs.privateCacheDir.mockReturnValue('/cache/private');
      updateArtifact = {
        config: { lockFiles: ['pkg/Manifest.toml'] },
        newPackageFileContent: 'new project',
        packageFileName: 'pkg/Project.toml',
        updatedDeps: [{ depName: 'Example', newVersion: '0.5.5' }],
      };
    });

    afterEach(() => {
      hostRules.clear();
    });

    it('returns null without updated deps or lock file maintenance', async () => {
      updateArtifact.updatedDeps = [];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('returns null without a manifest', async () => {
      updateArtifact.config = {};
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });

    it('returns null when the manifest cannot be read', async () => {
      manifestContents.push(null);
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.readLocalFile).toHaveBeenCalledWith(
        'pkg/Manifest.toml',
        'utf8',
      );
    });

    it('updates the manifest to the new versions, without builds', async () => {
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'pkg/Manifest.toml',
            contents: 'new',
          },
        },
      ]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(
        'pkg/Project.toml',
        'new project',
      );
      expect(execSnapshots).toMatchObject([
        {
          cmd: expect.toSatisfy(
            (cmd: string) =>
              cmd.startsWith(juliaCommand) &&
              cmd.endsWith(' Manifest.toml Example@0.5.5'),
          ),
          options: {
            env: {
              JULIA_DEPOT_PATH: '/cache/julia:/cache/private/julia-depot',
              JULIA_LOAD_PATH: '@stdlib',
              JULIA_PKG_PRECOMPILE_AUTO: '0',
              JULIA_PKG_USE_CLI_GIT: 'true',
              RENOVATE_JULIA_REGISTRY_URLS: '',
            },
          },
        },
      ]);
      expect(execSnapshots[0].cmd).toContain('julia_minor');
      expect(fs.ensureCacheDir).toHaveBeenCalledWith('julia/1.6');
    });

    it('takes the depot of the Julia that wrote the manifest', async () => {
      manifestContents.push('julia_version = "1.10.12"\n');
      manifestContents.push('new');
      mockExec();

      await updateArtifacts(updateArtifact);

      expect(fs.ensureCacheDir).toHaveBeenCalledWith('julia/1.10');
    });

    it('leaves out updated deps without a new version', async () => {
      updateArtifact.updatedDeps = [
        { depName: 'Example', newVersion: '0.5.5' },
        { depName: 'JSON' },
      ];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].cmd).toEndWith(' Manifest.toml Example@0.5.5');
    });

    it('runs Pkg as is when the repository may run package scripts', async () => {
      GlobalConfig.set({
        localDir: '',
        binarySource: 'global',
        allowScripts: true,
      });
      updateArtifact.config.ignoreScripts = false;
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].cmd).not.toContain('julia_minor');
    });

    it.each([
      [{ allowScripts: true }, {}],
      [{}, { ignoreScripts: false }],
    ])(
      'skips builds unless both allow scripts: %o, %o',
      async (globalConfig, repoConfig) => {
        GlobalConfig.set({
          localDir: '',
          binarySource: 'global',
          ...globalConfig,
        });
        updateArtifact.config = { ...updateArtifact.config, ...repoConfig };
        manifestContents.push('old');
        manifestContents.push('new');
        const execSnapshots = mockExec();

        await updateArtifacts(updateArtifact);

        expect(execSnapshots[0].cmd).toContain('julia_minor');
      },
    );

    it('updates each manifest of the package file', async () => {
      updateArtifact.config.lockFiles = [
        'pkg/Manifest-v1.13.toml',
        'pkg/Manifest.toml',
      ];
      manifestContents.push('old 1.13');
      manifestContents.push('new 1.13');
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'pkg/Manifest-v1.13.toml',
            contents: 'new 1.13',
          },
        },
        {
          file: {
            type: 'addition',
            path: 'pkg/Manifest.toml',
            contents: 'new',
          },
        },
      ]);
      expect(execSnapshots.map(({ cmd }) => cmd.split(' ').at(-2))).toEqual([
        'Manifest-v1.13.toml',
        'Manifest.toml',
      ]);
    });

    it('passes the manifest relative to the project', async () => {
      updateArtifact.config.lockFiles = ['Manifest.toml'];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await expect(updateArtifacts(updateArtifact)).resolves.toMatchObject([
        { file: { path: 'Manifest.toml' } },
      ]);
      expect(execSnapshots[0].cmd).toEndWith(` ../Manifest.toml Example@0.5.5`);
    });

    it('runs the Julia that wrote the manifest with juliaup', async () => {
      manifestContents.push('julia_version = "1.10.12"\n');
      manifestContents.push('new');
      const execSnapshots = mockExecAll();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots.map(({ cmd }) => cmd.split(' -e ')[0])).toEqual([
        'juliaup --version',
        'julia +1.10.12 --startup-file=no --history-file=no --project=.',
      ]);
    });

    it('runs Julia 1.6 with juliaup for a manifest without julia_version', async () => {
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExecAll();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[1].cmd).toStartWith('julia +1.6 ');
    });

    it('passes the juliaup environment variables', async () => {
      vi.stubEnv('JULIAUP_DEPOT_PATH', '/opt/juliaup');
      vi.stubEnv('JULIAUP_SERVER', 'https://mirror.example.com');
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExecAll();

      await updateArtifacts(updateArtifact);

      const juliaupEnv = {
        JULIAUP_DEPOT_PATH: '/opt/juliaup',
        JULIAUP_SERVER: 'https://mirror.example.com',
      };
      expect(execSnapshots).toMatchObject([
        { options: { env: juliaupEnv } },
        { options: { env: juliaupEnv } },
      ]);
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'JULIAUP_NIGHTLY_SERVER',
      );
    });

    it('looks for juliaup only with binarySource=global', async () => {
      GlobalConfig.set({ localDir: '', binarySource: 'install' });
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExecAll();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots).toHaveLength(1);
      expect(execSnapshots[0].cmd).toStartWith(juliaCommand);
    });

    it('updates all packages for lock file maintenance', async () => {
      updateArtifact.updatedDeps = [];
      updateArtifact.config.isLockFileMaintenance = true;
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots).toMatchObject([
        {
          cmd: expect.toSatisfy(
            (cmd: string) =>
              cmd.startsWith(juliaCommand) && cmd.endsWith(' Manifest.toml'),
          ),
        },
      ]);
    });

    it('returns null for an unchanged manifest', async () => {
      manifestContents.push('old');
      manifestContents.push('old');
      mockExec();
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('quotes package names', async () => {
      updateArtifact.updatedDeps = [{ depName: '|| date', newVersion: '1' }];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].cmd).toEndWith(` '|| date@1'`);
    });

    it('rethrows a temporary error', async () => {
      manifestContents.push('old');
      exec.mockRejectedValueOnce(new Error('spawn juliaup ENOENT'));
      exec.mockRejectedValueOnce(new Error(TEMPORARY_ERROR));
      await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
        TEMPORARY_ERROR,
      );
    });

    it('returns an artifact error when Pkg fails, and goes on', async () => {
      updateArtifact.config.lockFiles = [
        'pkg/Manifest-v1.13.toml',
        'pkg/Manifest.toml',
      ];
      manifestContents.push('old 1.13');
      manifestContents.push('old');
      manifestContents.push('new');
      mockExec();
      exec.mockRejectedValueOnce(
        new ExecError('julia failed', {
          cmd: '',
          stdout: '',
          stderr: 'ERROR: Julia 1.13.1 wrote Manifest-v1.13.toml',
          options: {},
        }),
      );

      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          artifactError: {
            fileName: 'pkg/Manifest-v1.13.toml',
            stderr: 'ERROR: Julia 1.13.1 wrote Manifest-v1.13.toml',
          },
        },
        {
          file: {
            type: 'addition',
            path: 'pkg/Manifest.toml',
            contents: 'new',
          },
        },
      ]);
    });
    it('passes the other registries of the branch and the updated deps', async () => {
      GlobalConfig.set({
        localDir: '',
        binarySource: 'global',
        allowCustomJuliaRegistries: true,
      });
      updateArtifact.config.registryUrls = [
        'General',
        'https://github.com/HolyLab/HolyLabRegistry',
      ];
      updateArtifact.updatedDeps = [
        {
          depName: 'Example',
          newVersion: '0.5.5',
          registryUrls: [
            'https://github.com/HolyLab/HolyLabRegistry',
            'git@example.com:org/Registry.git',
          ],
        },
      ];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].options?.env).toMatchObject({
        RENOVATE_JULIA_REGISTRY_URLS:
          'https://github.com/HolyLab/HolyLabRegistry\ngit@example.com:org/Registry.git',
      });
    });

    it('passes other registries only with allowCustomJuliaRegistries', async () => {
      updateArtifact.config.registryUrls = [
        'https://github.com/HolyLab/HolyLabRegistry',
      ];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].options?.env).toMatchObject({
        RENOVATE_JULIA_REGISTRY_URLS: '',
      });
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { registryUrls: ['https://github.com/HolyLab/HolyLabRegistry'] },
        'julia: allowCustomJuliaRegistries=true is required for registries other than General',
      );
    });

    it('leaves out registries at unsupported URLs', async () => {
      GlobalConfig.set({
        localDir: '',
        binarySource: 'global',
        allowCustomJuliaRegistries: true,
      });
      updateArtifact.config.registryUrls = ['file:///etc/Registry'];
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].options?.env).toMatchObject({
        RENOVATE_JULIA_REGISTRY_URLS: '',
      });
      expect(logger.logger.debug).toHaveBeenCalledWith(
        { registryUrl: 'file:///etc/Registry' },
        'Unsupported Julia registry URL',
      );
    });

    it('passes the git credentials of julia host rules', async () => {
      hostRules.add({
        hostType: 'julia',
        matchHost: 'https://git.example.com',
        token: 'some-token',
      });
      manifestContents.push('old');
      manifestContents.push('new');
      const execSnapshots = mockExec();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots[0].options?.env).toMatchObject({
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_0:
          'url.https://ssh:some-token@git.example.com/.insteadOf',
        GIT_CONFIG_VALUE_0: 'ssh://git@git.example.com/',
      });
    });

    describe('with binarySource=install', () => {
      beforeEach(() => {
        vi.stubEnv('CONTAINERBASE', 'true');
        GlobalConfig.set({ localDir: '', binarySource: 'install' });
        vi.mocked(getPkgReleases).mockResolvedValue({
          releases: [
            { version: '1.6.6' },
            { version: '1.6.7' },
            { version: '1.10.12' },
            { version: '1.10.14' },
          ],
        });
      });

      it.each`
        manifest                         | constraints              | version
        ${'julia_version = "1.10.12"\n'} | ${undefined}             | ${'1.10.12'}
        ${'old'}                         | ${undefined}             | ${'1.6.7'}
        ${'julia_version = "1.10.12"\n'} | ${{ julia: '~1.10.12' }} | ${'1.10.14'}
      `(
        'installs Julia $version for $manifest with constraints $constraints',
        async ({ manifest, constraints, version }) => {
          updateArtifact.config.constraints = constraints;
          manifestContents.push(manifest);
          manifestContents.push('new');
          const execSnapshots = mockExecAll();

          await updateArtifacts(updateArtifact);

          expect(execSnapshots.map(({ cmd }) => cmd.split(' -e ')[0])).toEqual([
            `install-tool julia ${version}`,
            'julia --startup-file=no --history-file=no --project=.',
          ]);
        },
      );
    });
  });
});
