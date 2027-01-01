import { fs } from '~test/util.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import * as nugetUtil from '../nuget/util.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './artifacts.ts';
import * as tool from './tool.ts';
import type { PaketManagerData } from './types.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/paket/artifacts', () => {
  const packageFileName = '/app/test/paket.dependencies';

  beforeEach(() => {
    vi.spyOn(nugetUtil, 'findDotnetToolVersion').mockResolvedValue(null);
    vi.spyOn(nugetUtil, 'findGlobalJson').mockResolvedValue(null);
    fs.getSiblingFileName.mockImplementation(
      (fileName: string, siblingName: string) => {
        if (fileName !== packageFileName) {
          throw new Error(`Not expected fileName: ${fileName}`);
        }
        if (siblingName !== 'paket.lock') {
          throw new Error(`Not expected siblingName: ${siblingName}`);
        }
        return '/app/test/paket.lock';
      },
    );
  });

  describe('updateArtifacts()', () => {
    const updateArtifact: UpdateArtifact<PaketManagerData> = {
      config: {},
      packageFileName,
      newPackageFileContent: 'Fake package content',
      updatedDeps: [
        {
          depName: 'xunit',
          newVersion: '2.9.3',
          managerData: { group: 'Main' },
        },
      ],
    };
    const lockFileName = '/app/test/paket.lock';
    const toolConstraints = [
      { toolName: 'dotnet', constraint: undefined },
      { toolName: 'paket', constraint: undefined },
    ];

    function mockLockFileChangedByTool(
      toolSpy: ReturnType<typeof vi.spyOn>,
      newContentLockFile: string,
    ): void {
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);

          if (toolSpy.mock.calls.length === 0) {
            return Promise.resolve('Old fake lock file content');
          }
          return Promise.resolve(newContentLockFile);
        },
      );
    }

    it('updates the given package only', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      const newContentLockFile = 'New fake lock file content';
      mockLockFileChangedByTool(toolSpy, newContentLockFile);

      const result = await updateArtifacts(updateArtifact);

      expect(fs.readLocalFile).toHaveBeenCalledWith(lockFileName, 'utf8');
      expect(fs.writeLocalFile).toHaveBeenCalledExactlyOnceWith(
        packageFileName,
        'Fake package content',
      );
      expect(toolSpy).toHaveBeenCalledExactlyOnceWith(
        lockFileName,
        [{ packageName: 'xunit', version: '2.9.3', group: 'Main' }],
        toolConstraints,
      );
      expect(result).toEqual([
        {
          file: {
            type: 'addition',
            path: lockFileName,
            contents: newContentLockFile,
          },
        },
      ]);
    });

    it('updates each updated package in a single tool call', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      mockLockFileChangedByTool(toolSpy, 'New fake lock file content');

      const result = await updateArtifacts({
        ...updateArtifact,
        updatedDeps: [
          {
            depName: 'xunit',
            newVersion: '2.9.3',
            managerData: { group: 'Main' },
          },
          {
            depName: 'Fake',
            newVersion: '5.16',
            managerData: { group: 'GroupA' },
          },
        ],
      });

      expect(toolSpy).toHaveBeenCalledExactlyOnceWith(
        lockFileName,
        [
          { packageName: 'xunit', version: '2.9.3', group: 'Main' },
          { packageName: 'Fake', version: '5.16', group: 'GroupA' },
        ],
        toolConstraints,
      );
      expect(result).toBeArrayOfSize(1);
    });

    it('skips deps missing newVersion', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      mockLockFileChangedByTool(toolSpy, 'New fake lock file content');

      const result = await updateArtifacts({
        ...updateArtifact,
        updatedDeps: [
          {
            depName: 'xunit',
            newVersion: '2.9.3',
            managerData: { group: 'Main' },
          },
          { depName: 'Fake' },
        ],
      });

      expect(toolSpy).toHaveBeenCalledExactlyOnceWith(
        lockFileName,
        [{ packageName: 'xunit', version: '2.9.3', group: 'Main' }],
        toolConstraints,
      );
      expect(result).toBeArrayOfSize(1);
    });

    it('return null if all deps are missing depName', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve('Old fake lock file content');
        },
      );

      const result = await updateArtifacts({
        ...updateArtifact,
        updatedDeps: [{ newVersion: '5.16', managerData: { group: 'Main' } }],
      });

      expect(toolSpy).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('updates all packages during lock file maintenance', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      mockLockFileChangedByTool(toolSpy, 'New fake lock file content');

      const result = await updateArtifacts({
        ...updateArtifact,
        config: { isLockFileMaintenance: true },
        updatedDeps: [],
      });

      expect(toolSpy).toHaveBeenCalledExactlyOnceWith(
        lockFileName,
        [{}],
        toolConstraints,
      );
      expect(result).toBeArrayOfSize(1);
    });

    it('return null if lock file not found', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve(null);
        },
      );

      const result = await updateArtifacts(updateArtifact);

      expect(toolSpy).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('return null if no updated deps', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve('Old fake lock file content');
        },
      );

      const result = await updateArtifacts({
        ...updateArtifact,
        updatedDeps: [],
      });

      expect(toolSpy).not.toHaveBeenCalled();
      expect(result).toBeNull();
    });

    it('return null if no changes', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve('Old fake lock file content');
        },
      );

      const result = await updateArtifacts(updateArtifact);

      expect(fs.readLocalFile).toHaveBeenCalledWith(lockFileName, 'utf8');
      expect(result).toBeNull();
    });

    it('return artifact error if cmd failed', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockRejectedValue(new Error('Cmd error'));
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve('Old fake lock file content');
        },
      );

      const result = await updateArtifacts(updateArtifact);

      expect(result).toEqual([
        {
          artifactError: {
            fileName: lockFileName,
            stderr: 'Cmd error',
          },
        },
      ]);
    });

    it('return artifact error with the cmd output', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockRejectedValue(
        Object.assign(new Error('Cmd error'), {
          stdout: 'Paket error',
          stderr: '',
        }),
      );
      fs.readLocalFile.mockResolvedValue('Old fake lock file content');

      const result = await updateArtifacts(updateArtifact);

      expect(result).toEqual([
        { artifactError: { fileName: lockFileName, stderr: 'Paket error' } },
      ]);
    });

    it('prefers stderr over stdout in artifact error', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockRejectedValue(
        Object.assign(new Error('Cmd error'), {
          stdout: 'Paket output',
          stderr: 'Dotnet error',
        }),
      );
      fs.readLocalFile.mockResolvedValue('Old fake lock file content');

      const result = await updateArtifacts(updateArtifact);

      expect(result).toEqual([
        { artifactError: { fileName: lockFileName, stderr: 'Dotnet error' } },
      ]);
    });

    it.each`
      configured   | toolVersion | sdkVersion   | paket        | dotnet
      ${undefined} | ${'9.0.2'}  | ${undefined} | ${'9.0.2'}   | ${undefined}
      ${undefined} | ${'9.0.2'}  | ${'8.0.100'} | ${'9.0.2'}   | ${'8.0.100'}
      ${undefined} | ${null}     | ${'8.0.100'} | ${undefined} | ${undefined}
      ${'10.0.0'}  | ${'9.0.2'}  | ${'8.0.100'} | ${'10.0.0'}  | ${'8.0.100'}
      ${'10.0.0'}  | ${null}     | ${'8.0.100'} | ${'10.0.0'}  | ${'8.0.100'}
    `(
      'uses Paket $paket and SDK $dotnet for configured Paket $configured, manifest $toolVersion and global.json $sdkVersion',
      async ({ configured, toolVersion, sdkVersion, paket, dotnet }) => {
        const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
        toolSpy.mockResolvedValue();
        mockLockFileChangedByTool(toolSpy, 'New fake lock file content');
        vi.spyOn(nugetUtil, 'findDotnetToolVersion').mockResolvedValue(
          toolVersion,
        );
        vi.spyOn(nugetUtil, 'findGlobalJson').mockResolvedValue({
          sdk: { version: sdkVersion },
        });

        await updateArtifacts({
          ...updateArtifact,
          config: { constraints: { paket: configured } },
        });

        expect(toolSpy).toHaveBeenCalledExactlyOnceWith(
          lockFileName,
          [{ packageName: 'xunit', version: '2.9.3', group: 'Main' }],
          [
            { toolName: 'dotnet', constraint: dotnet },
            { toolName: 'paket', constraint: paket },
          ],
        );
      },
    );

    it('uses the tool versions of the directory of each package file', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockResolvedValue();
      fs.getSiblingFileName.mockImplementation((fileName: string) =>
        fileName.replace('paket.dependencies', 'paket.lock'),
      );
      fs.readLocalFile.mockResolvedValue('Old fake lock file content');
      vi.spyOn(nugetUtil, 'findDotnetToolVersion').mockImplementation(
        (fileName: string) =>
          Promise.resolve(fileName.startsWith('a/') ? '9.0.2' : '8.0.3'),
      );

      for (const directory of ['a', 'b']) {
        await updateArtifacts({
          ...updateArtifact,
          packageFileName: `${directory}/paket.dependencies`,
        });
      }

      expect(toolSpy.mock.calls).toEqual([
        [
          'a/paket.lock',
          expect.anything(),
          [
            { toolName: 'dotnet', constraint: undefined },
            { toolName: 'paket', constraint: '9.0.2' },
          ],
        ],
        [
          'b/paket.lock',
          expect.anything(),
          [
            { toolName: 'dotnet', constraint: undefined },
            { toolName: 'paket', constraint: '8.0.3' },
          ],
        ],
      ]);
    });

    it('rethrow temporary error', async () => {
      const toolSpy = vi.spyOn(tool, 'runPaketUpdate');
      toolSpy.mockRejectedValue(new Error(TEMPORARY_ERROR));
      fs.readLocalFile.mockImplementation(
        (filename: string, _encoding: 'utf8') => {
          expect(filename).toEqual(lockFileName);
          return Promise.resolve('Old fake lock file content');
        },
      );

      await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
        TEMPORARY_ERROR,
      );
    });
  });
});
