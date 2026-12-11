import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import { exec as _exec } from '../../../util/exec/index.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './artifacts.ts';

vi.mock('../../../util/exec/index.ts');
vi.mock('../../../util/fs/index.ts');

const exec = vi.mocked(_exec);

const globalConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  localDir: '',
  binarySource: 'global',
};

describe('modules/manager/bun/artifacts', () => {
  describe('updateArtifacts()', () => {
    let updateArtifact: UpdateArtifact;

    beforeEach(() => {
      GlobalConfig.set(globalConfig);
      updateArtifact = {
        config: {},
        newPackageFileContent: '',
        packageFileName: '',
        updatedDeps: [],
      };
    });

    it('skips if no updatedDeps and no lockFileMaintenance', async () => {
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('skips if no lock file in config', async () => {
      updateArtifact.updatedDeps = [{}];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    describe('when using .lockb lockfile format', () => {
      it('skips if cannot read lock file', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      });

      it('returns null if lock content unchanged', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      });

      it('returns updated lock content', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lockb',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('updates lock file when workspace package is updated', async () => {
        updateArtifact.packageFileName = 'packages/workspace-a/package.json';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        const result = await updateArtifacts(updateArtifact);

        expect(result).toEqual([
          {
            file: {
              path: 'bun.lockb',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);

        expect(exec).toHaveBeenCalledWith('bun install --ignore-scripts', {
          cwdFile: 'bun.lockb',
          docker: {},
          toolConstraints: [
            {
              toolName: 'bun',
            },
          ],
        });
      });

      it('writes configured npmrc for the bun artifact command', async () => {
        updateArtifact.packageFileName = 'package.json';
        const configuredNpmrc = 'registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'], configuredNpmrc },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        fs.readLocalFile.mockResolvedValueOnce(null);
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledTimes(2);
        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          'registry=https://registry.example.com/\n',
        );
      });

      it('decodes a literal \\n in the configured npmrc', async () => {
        const configuredNpmrc =
          'save-exact=true\\n@scope:registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'], configuredNpmrc },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        fs.readLocalFile.mockResolvedValueOnce(null);
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          'save-exact=true\n@scope:registry=https://registry.example.com/\n',
        );
      });

      it('writes a workspace npmrc beside the root lockfile', async () => {
        updateArtifact.packageFileName = 'packages/workspace-a/package.json';
        const configuredNpmrc = '@scope:registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'], configuredNpmrc },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // no .npmrc in the lockfile directory
        fs.readLocalFile.mockResolvedValueOnce(null);
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledTimes(2);
        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          '@scope:registry=https://registry.example.com/\n',
        );
      });

      it('updates a nested lockfile without writing an .npmrc when none is configured', async () => {
        const lockFile = 'app/bun.lockb';
        const newLock = Buffer.from('new');
        updateArtifact.packageFileName = 'app/package.json';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: [lockFile] },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        fs.readLocalFile.mockResolvedValueOnce(null);
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          { file: { path: lockFile, type: 'addition', contents: newLock } },
        ]);
        expect(fs.writeLocalFile).not.toHaveBeenCalledWith(
          'app/.npmrc',
          expect.anything(),
        );
      });

      it('writes the configured npmrc instead of the npmrc resolved for a package file', async () => {
        updateArtifact.packageFileName = 'packages/app/package.json';
        // resolved during extraction from packages/app/.npmrc and copied onto the branch
        Object.assign(updateArtifact.config, {
          npmrc: '@scope:registry=https://workspace.example.com/',
        });
        const configuredNpmrc = '@scope:registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'], configuredNpmrc },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        // original .npmrc in the lockfile directory
        fs.readLocalFile.mockResolvedValueOnce(
          '@scope:registry=https://root.example.com/',
        );
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          '@scope:registry=https://registry.example.com/\n',
        );
        expect(fs.writeLocalFile).not.toHaveBeenCalledWith(
          '.npmrc',
          expect.stringContaining('workspace.example.com'),
        );
      });

      it('writes the configured npmrc beside a nested lockfile without an .npmrc', async () => {
        const lockFile = 'app/bun.lockb';
        updateArtifact.packageFileName = 'app/package.json';
        const configuredNpmrc = '@scope:registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: [lockFile], configuredNpmrc },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        // no .npmrc in the lockfile directory
        fs.readLocalFile.mockResolvedValueOnce(null);
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          'app/.npmrc',
          '@scope:registry=https://registry.example.com/\n',
        );
      });

      it('merges configured npmrc with repo .npmrc when npmrcMerge=true', async () => {
        updateArtifact.packageFileName = 'packages/workspace-a/package.json';
        const configuredNpmrc = '@scope:registry=https://registry.example.com/';
        const npmrcMerge = true;
        updateArtifact.updatedDeps = [
          {
            manager: 'bun',
            lockFiles: ['bun.lockb'],
            configuredNpmrc,
            configuredNpmrcMerge: npmrcMerge,
          },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // original .npmrc in the lockfile directory
        fs.readLocalFile.mockResolvedValueOnce(
          'registry=https://repo.example.com/',
        );
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledTimes(3);
        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          '@scope:registry=https://registry.example.com/\nregistry=https://repo.example.com/\n',
        );
        // original .npmrc is restored afterwards
        expect(fs.writeLocalFile).toHaveBeenNthCalledWith(
          3,
          '.npmrc',
          'registry=https://repo.example.com/',
        );
      });

      it('restores a repository .npmrc when every setting was filtered out', async () => {
        const originalNpmrc = 'package-lock=false';
        updateArtifact.packageFileName = 'package.json';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        fs.readLocalFile.mockResolvedValueOnce(originalNpmrc);
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledWith('.npmrc', '\n');
        expect(fs.writeLocalFile).toHaveBeenLastCalledWith(
          '.npmrc',
          originalNpmrc,
        );
      });

      it('ignores repo .npmrc when npmrcMerge=false', async () => {
        updateArtifact.packageFileName = 'packages/workspace-a/package.json';
        const configuredNpmrc = '@scope:registry=https://registry.example.com/';
        const npmrcMerge = false;
        updateArtifact.updatedDeps = [
          {
            manager: 'bun',
            lockFiles: ['bun.lockb'],
            configuredNpmrc,
            configuredNpmrcMerge: npmrcMerge,
          },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // original .npmrc in the lockfile directory
        fs.readLocalFile.mockResolvedValueOnce(
          'registry=https://repo.example.com/',
        );
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledTimes(3);
        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          '@scope:registry=https://registry.example.com/\n',
        );
        // original .npmrc is restored afterwards
        expect(fs.writeLocalFile).toHaveBeenNthCalledWith(
          3,
          '.npmrc',
          'registry=https://repo.example.com/',
        );
      });

      it('supports lockFileMaintenance', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        updateArtifact.config.isLockFileMaintenance = true;
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lockb',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('supports lockFileMaintenance (without updated deps)', async () => {
        updateArtifact.config.lockFiles = ['bun.lockb'];
        updateArtifact.config.isLockFileMaintenance = true;
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lockb',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('takes the configured npmrc of the bun upgrade of a grouped branch', async () => {
        updateArtifact.packageFileName = 'package.json';
        updateArtifact.config.lockFiles = ['bun.lockb'];
        updateArtifact.config.isLockFileMaintenance = true;
        // the branch config came from an npm upgrade of the group
        Object.assign(updateArtifact.config, {
          npmrc: 'registry=https://npm.example.com/',
        });
        updateArtifact.config.upgrades = [
          {
            manager: 'npm',
            packageFile: 'other/package.json',
            configuredNpmrc: 'registry=https://npm.example.com/',
          },
          {
            manager: 'bun',
            packageFile: 'package.json',
            lockFiles: ['bun.lockb'],
            configuredNpmrc: 'registry=https://bun.example.com/',
          },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        fs.readLocalFile.mockResolvedValueOnce(null);
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

        await updateArtifacts(updateArtifact);

        expect(fs.writeLocalFile).toHaveBeenCalledWith(
          '.npmrc',
          'registry=https://bun.example.com/\n',
        );
      });

      it('handles temporary error', async () => {
        const execError = new ExecError(TEMPORARY_ERROR, {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        });
        updateArtifact.packageFileName = 'package.json';
        const configuredNpmrc = 'registry=https://registry.example.com/';
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'], configuredNpmrc },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        exec.mockRejectedValueOnce(execError);
        await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
          TEMPORARY_ERROR,
        );
        expect(fs.writeLocalFile).toHaveBeenCalledTimes(3);
        expect(fs.writeLocalFile).toHaveBeenNthCalledWith(
          3,
          '.npmrc',
          '# dummy',
        );
      });

      it('handles full error', async () => {
        const execError = new ExecError('nope', {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        });
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        exec.mockRejectedValueOnce(execError);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          { artifactError: { fileName: 'bun.lockb', stderr: 'nope' } },
        ]);
      });

      it('restores .npmrc when the install fails', async () => {
        const execError = new ExecError('nope', {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        });
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lockb'] },
        ];
        fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        exec.mockRejectedValueOnce(execError);

        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          { artifactError: { fileName: 'bun.lockb', stderr: 'nope' } },
        ]);

        expect(fs.writeLocalFile).toHaveBeenCalledWith('.npmrc', '# dummy');
      });
    });

    describe('when using .lock lockfile format', () => {
      it('skips if cannot read lock file', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      });

      it('returns null if lock content unchanged', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      });

      it('returns updated lock content', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lock',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('supports lockFileMaintenance', async () => {
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        updateArtifact.config.isLockFileMaintenance = true;
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lock',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('supports lockFileMaintenance (without updated deps)', async () => {
        updateArtifact.config.lockFiles = ['bun.lock'];
        updateArtifact.config.isLockFileMaintenance = true;
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        // npmrc
        fs.readLocalFile.mockResolvedValueOnce('# dummy');
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          {
            file: {
              path: 'bun.lock',
              type: 'addition',
              contents: newLock,
            },
          },
        ]);
      });

      it('handles temporary error', async () => {
        const execError = new ExecError(TEMPORARY_ERROR, {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        });
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        exec.mockRejectedValueOnce(execError);
        await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
          TEMPORARY_ERROR,
        );
      });

      it('handles full error', async () => {
        const execError = new ExecError('nope', {
          cmd: '',
          stdout: '',
          stderr: '',
          options: {},
        });
        updateArtifact.updatedDeps = [
          { manager: 'bun', lockFiles: ['bun.lock'] },
        ];
        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        exec.mockRejectedValueOnce(execError);
        await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
          { artifactError: { fileName: 'bun.lock', stderr: 'nope' } },
        ]);
      });
    });

    it('falls back to the extracted bun constraint', async () => {
      updateArtifact.config = { extractedConstraints: { bun: '1.1.0' } };
      updateArtifact.updatedDeps = [
        { manager: 'bun', lockFiles: ['bun.lock'] },
      ];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);

      await updateArtifacts(updateArtifact);

      expect(exec).toHaveBeenCalledWith(
        'bun install --ignore-scripts',
        expect.objectContaining({
          toolConstraints: [{ toolName: 'bun', constraint: '1.1.0' }],
        }),
      );
    });
  });

  describe('bun command execution', () => {
    it('check install options with configs', async () => {
      const lockfileFormats = ['bun.lockb', 'bun.lock'];
      const testCases = [
        {
          allowScripts: undefined,
          ignoreScripts: undefined,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: false,
          ignoreScripts: undefined,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: true,
          ignoreScripts: undefined,
          expectedCmd: 'bun install',
        },
        {
          allowScripts: undefined,
          ignoreScripts: true,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: undefined,
          ignoreScripts: false,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: false,
          ignoreScripts: true,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: false,
          ignoreScripts: false,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: true,
          ignoreScripts: true,
          expectedCmd: 'bun install --ignore-scripts',
        },
        {
          allowScripts: true,
          ignoreScripts: false,
          expectedCmd: 'bun install',
        },
      ];

      for (const lockFile of lockfileFormats) {
        for (const testCase of testCases) {
          GlobalConfig.set({
            ...globalConfig,
            allowScripts: testCase.allowScripts,
          });
          const updateArtifact: UpdateArtifact = {
            config: { ignoreScripts: testCase.ignoreScripts },
            newPackageFileContent: '',
            packageFileName: '',
            updatedDeps: [{ manager: 'bun', lockFiles: [lockFile] }],
          };

          const oldLock = Buffer.from('old');
          fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
          const newLock = Buffer.from('new');
          fs.readLocalFile.mockResolvedValueOnce(newLock as never);

          await updateArtifacts(updateArtifact);

          expect(exec).toHaveBeenCalledExactlyOnceWith(testCase.expectedCmd, {
            cwdFile: lockFile,
            docker: {},
            toolConstraints: [
              {
                toolName: 'bun',
              },
            ],
          });

          exec.mockClear();
          GlobalConfig.reset();
        }
      }
    });
  });
});
