import { exec, mockExecAll } from '~test/exec-util.ts';
import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './index.ts';

vi.mock('../../../util/fs/index.ts');

const cowboy = { depName: 'cowboy', depType: 'default' };

function execError(message: string): ExecError {
  return new ExecError(message, {
    cmd: '',
    stdout: '',
    stderr: '',
    options: {},
  });
}

describe('modules/manager/rebar/artifacts', () => {
  describe('updateArtifacts()', () => {
    let updateArtifact: UpdateArtifact;

    beforeEach(() => {
      GlobalConfig.set({ localDir: '' });
      updateArtifact = {
        config: {},
        newPackageFileContent: '{deps, [cowboy]}.',
        packageFileName: 'rebar.config',
        updatedDeps: [],
      };
    });

    it('skips if no updatedDeps and no lockFileMaintenance', async () => {
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.findLocalSiblingOrParent).not.toHaveBeenCalled();
    });

    it('skips profile deps, which are not in rebar.lock', async () => {
      updateArtifact.updatedDeps = [{ depName: 'meck', depType: 'test' }];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.findLocalSiblingOrParent).not.toHaveBeenCalled();
    });

    it('skips if no lock file is found', async () => {
      updateArtifact.updatedDeps = [cowboy];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });

    it('skips if the lock file is empty', async () => {
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(execSnapshots).toBeEmptyArray();
    });

    it('returns null if lock content unchanged', async () => {
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('old');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(execSnapshots).toMatchObject([{ cmd: 'rebar3 upgrade cowboy' }]);
    });

    it('returns updated lock content', async () => {
      updateArtifact.updatedDeps = [
        cowboy,
        { depName: 'meck', depType: 'test' },
        { depName: 'nova', depType: 'default' },
      ];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('new');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { file: { type: 'addition', path: 'rebar.lock', contents: 'new' } },
      ]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(
        'rebar.config',
        '{deps, [cowboy]}.',
      );
      expect(execSnapshots).toMatchObject([
        { cmd: 'rebar3 upgrade cowboy,nova' },
      ]);
    });

    it('runs rebar3 next to a lock file in a parent directory', async () => {
      updateArtifact.packageFileName = 'apps/my_app/rebar.config';
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('new');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { file: { type: 'addition', path: 'rebar.lock', contents: 'new' } },
      ]);
      expect(fs.findLocalSiblingOrParent).toHaveBeenCalledWith(
        'apps/my_app/rebar.config',
        'rebar.lock',
      );
      expect(execSnapshots).toMatchObject([
        { cmd: 'rebar3 upgrade cowboy', options: { cwd: '.' } },
      ]);
    });

    it('skips lockFileMaintenance for an umbrella app', async () => {
      updateArtifact.packageFileName = 'apps/my_app/rebar.config';
      updateArtifact.config.isLockFileMaintenance = true;
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
      expect(execSnapshots).toBeEmptyArray();
    });

    it('supports lockFileMaintenance', async () => {
      updateArtifact.config.isLockFileMaintenance = true;
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('new');
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { file: { type: 'addition', path: 'rebar.lock', contents: 'new' } },
      ]);
      expect(execSnapshots).toMatchObject([{ cmd: 'rebar3 upgrade --all' }]);
    });

    it('passes the erlang constraint', async () => {
      vi.stubEnv('CONTAINERBASE', 'true');
      updateArtifact.updatedDeps = [cowboy];
      updateArtifact.config.constraints = { erlang: '27.3.4.6' };
      GlobalConfig.set({ localDir: '', binarySource: 'install' });
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('new');
      const execSnapshots = mockExecAll();
      await updateArtifacts(updateArtifact);
      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool erlang 27.3.4.6' },
        { cmd: 'rebar3 upgrade cowboy' },
      ]);
    });

    it('prevents injections', async () => {
      updateArtifact.updatedDeps = [{ depName: '|| date', depType: 'default' }];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.readLocalFile.mockResolvedValueOnce('new');
      const execSnapshots = mockExecAll();
      await updateArtifacts(updateArtifact);
      expect(execSnapshots).toMatchObject([
        { cmd: `rebar3 upgrade '|| date'` },
      ]);
    });

    it('rethrows temporary errors', async () => {
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      exec.mockRejectedValueOnce(execError(TEMPORARY_ERROR));
      await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
        TEMPORARY_ERROR,
      );
    });

    it('returns an artifact error if rebar3 fails', async () => {
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      exec.mockRejectedValueOnce(execError('fake_rebar3_failure'));
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          artifactError: {
            fileName: 'rebar.lock',
            stderr: 'fake_rebar3_failure',
          },
        },
      ]);
    });

    it('returns an artifact error if rebar.config cannot be written', async () => {
      updateArtifact.updatedDeps = [cowboy];
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('rebar.lock');
      fs.readLocalFile.mockResolvedValueOnce('old');
      fs.writeLocalFile.mockRejectedValueOnce(new Error('write failed'));
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { artifactError: { fileName: 'rebar.lock', stderr: 'write failed' } },
      ]);
    });
  });
});
