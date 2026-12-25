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

const installCmd =
  'nub install --lockfile-only --no-frozen-lockfile --minimum-release-age=0';

describe('modules/manager/nub/artifacts', () => {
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

    it('skips if cannot read lock file', async () => {
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
      ];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('returns null if lock content unchanged', async () => {
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
      ];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('returns updated lock content', async () => {
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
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
            path: 'nub.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
    });

    it('updates lock file when workspace package is updated', async () => {
      updateArtifact.packageFileName = 'packages/workspace-a/package.json';
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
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
            path: 'nub.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);

      expect(exec).toHaveBeenCalledWith(`${installCmd} --ignore-scripts`, {
        cwdFile: 'nub.lock',
        docker: {},
        toolConstraints: [
          {
            toolName: 'nub',
          },
        ],
      });
    });

    it('supports lockFileMaintenance', async () => {
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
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
            path: 'nub.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
      expect(fs.deleteLocalFile).toHaveBeenCalledWith('nub.lock');
    });

    it('supports lockFileMaintenance (without updated deps)', async () => {
      updateArtifact.config.lockFiles = ['nub.lock'];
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
            path: 'nub.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
      expect(fs.deleteLocalFile).toHaveBeenCalledWith('nub.lock');
    });

    it('handles temporary error', async () => {
      const execError = new ExecError(TEMPORARY_ERROR, {
        cmd: '',
        stdout: '',
        stderr: '',
        options: {},
      });
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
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
        { manager: 'nub', lockFiles: ['nub.lock'] },
      ];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      exec.mockRejectedValueOnce(execError);
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { artifactError: { fileName: 'nub.lock', stderr: 'nope' } },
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
        { manager: 'nub', lockFiles: ['nub.lock'] },
      ];
      fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
      // npmrc
      fs.readLocalFile.mockResolvedValueOnce('# dummy');
      exec.mockRejectedValueOnce(execError);

      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { artifactError: { fileName: 'nub.lock', stderr: 'nope' } },
      ]);

      expect(fs.writeLocalFile).toHaveBeenCalledWith('.npmrc', '# dummy');
    });

    it('falls back to the extracted nub constraint', async () => {
      updateArtifact.config = { extractedConstraints: { nub: '0.9.3' } };
      updateArtifact.updatedDeps = [
        { manager: 'nub', lockFiles: ['nub.lock'] },
      ];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);

      await updateArtifacts(updateArtifact);

      expect(exec).toHaveBeenCalledWith(
        `${installCmd} --ignore-scripts`,
        expect.objectContaining({
          toolConstraints: [{ toolName: 'nub', constraint: '0.9.3' }],
        }),
      );
    });
  });

  describe('nub command execution', () => {
    it.each`
      allowScripts | ignoreScripts | expectedCmd
      ${undefined} | ${undefined}  | ${`${installCmd} --ignore-scripts`}
      ${false}     | ${undefined}  | ${`${installCmd} --ignore-scripts`}
      ${true}      | ${undefined}  | ${installCmd}
      ${undefined} | ${true}       | ${`${installCmd} --ignore-scripts`}
      ${undefined} | ${false}      | ${`${installCmd} --ignore-scripts`}
      ${false}     | ${true}       | ${`${installCmd} --ignore-scripts`}
      ${false}     | ${false}      | ${`${installCmd} --ignore-scripts`}
      ${true}      | ${true}       | ${`${installCmd} --ignore-scripts`}
      ${true}      | ${false}      | ${installCmd}
    `(
      'uses $expectedCmd when allowScripts=$allowScripts and ignoreScripts=$ignoreScripts',
      async ({ allowScripts, ignoreScripts, expectedCmd }) => {
        GlobalConfig.set({
          ...globalConfig,
          allowScripts,
        });
        const updateArtifact: UpdateArtifact = {
          config: { ignoreScripts },
          newPackageFileContent: '',
          packageFileName: '',
          updatedDeps: [{ manager: 'nub', lockFiles: ['nub.lock'] }],
        };

        const oldLock = Buffer.from('old');
        fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
        const newLock = Buffer.from('new');
        fs.readLocalFile.mockResolvedValueOnce(newLock as never);

        await updateArtifacts(updateArtifact);

        expect(exec).toHaveBeenCalledExactlyOnceWith(expectedCmd, {
          cwdFile: 'nub.lock',
          docker: {},
          toolConstraints: [
            {
              toolName: 'nub',
            },
          ],
        });
      },
    );
  });
});
