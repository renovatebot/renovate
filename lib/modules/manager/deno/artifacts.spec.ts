import type { DirectoryResult } from 'tmp-promise';
import tmp from 'tmp-promise';
import { mockExecAll } from '~test/exec-util.ts';
import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import * as hostRules from '../../../util/host-rules.ts';
import type { UpdateArtifact } from '../types.ts';
import { updateArtifacts } from './artifacts.ts';
import type { DenoManagerData } from './types.ts';

vi.mock('../../../util/fs/index.ts');

const updateArtifact: UpdateArtifact<DenoManagerData> = {
  config: {
    constraints: { deno: '2.4.5' },
  },
  newPackageFileContent: '',
  packageFileName: '',
  updatedDeps: [],
};

describe('modules/manager/deno/artifacts', () => {
  describe('updateArtifacts()', () => {
    let localDirResult: DirectoryResult;
    let localDir: string;

    beforeEach(async () => {
      localDirResult = await tmp.dir({ unsafeCleanup: true });
      localDir = localDirResult.path;

      GlobalConfig.set({ localDir, binarySource: 'global' });
    });

    afterEach(async () => {
      await localDirResult?.cleanup();
    });

    it('skips if no updatedDeps and no lockFileMaintenance', async () => {
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('skips if no lock file in config', async () => {
      updateArtifact.updatedDeps = [{}];
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('skips and returns an error if cannot read lock file', async () => {
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          artifactError: {
            fileName: 'deno.lock',
            stderr: `Failed to read "deno.lock"`,
          },
        },
      ]);
    });

    it('returns null if lock content unchanged', async () => {
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toBeNull();
    });

    it('returns updated lock content', async () => {
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      const newLock = Buffer.from('new');
      fs.readLocalFile.mockResolvedValueOnce(newLock as never);
      mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            path: 'deno.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
    });

    it('change directory if import map is used', async () => {
      updateArtifact.updatedDeps = [
        {
          manager: 'deno',
          lockFiles: ['sub/deno.lock'],
          packageFile: 'import_map.json',
          managerData: { importMapReferrer: 'sub/deno.json' },
        },
      ];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      const newLock = Buffer.from('new');
      fs.readLocalFile.mockResolvedValueOnce(newLock as never);
      mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            path: 'sub/deno.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
    });

    it('supports lockFileMaintenance', async () => {
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      updateArtifact.config.isLockFileMaintenance = true;
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      const newLock = Buffer.from('new');
      fs.readLocalFile.mockResolvedValueOnce(newLock as never);
      mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            path: 'deno.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
    });

    it('falls back to the extracted deno constraint', async () => {
      vi.stubEnv('CONTAINERBASE', 'true');
      GlobalConfig.set({ localDir, binarySource: 'install' });
      const execSnapshots = mockExecAll();
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      fs.readLocalFile.mockResolvedValueOnce(Buffer.from('new') as never);

      await updateArtifacts({
        ...updateArtifact,
        config: { extractedConstraints: { deno: '2.4.5' } },
        updatedDeps: [{ lockFiles: ['deno.lock'] }],
      });

      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool deno 2.4.5' },
        { cmd: 'deno install --frozen=false' },
      ]);
    });

    it('handles temporary error', async () => {
      const execError = new ExecError(TEMPORARY_ERROR, {
        cmd: '',
        stdout: '',
        stderr: '',
        options: { encoding: 'utf8' },
      });
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      mockExecAll(execError);
      await expect(updateArtifacts(updateArtifact)).rejects.toThrow(
        TEMPORARY_ERROR,
      );
    });

    it('handles full error', async () => {
      const execError = new ExecError('nope', {
        cmd: '',
        stdout: '',
        stderr: '',
        options: { encoding: 'utf8' },
      });
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      mockExecAll(execError);
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { artifactError: { fileName: 'deno.lock', stderr: 'nope' } },
      ]);
    });

    it('restores .npmrc when the install fails', async () => {
      const execError = new ExecError('nope', {
        cmd: '',
        stdout: '',
        stderr: '',
        options: { encoding: 'utf8' },
      });
      updateArtifact.updatedDeps = [{ lockFiles: ['deno.lock'] }];
      fs.readLocalFile.mockResolvedValueOnce(Buffer.from('old') as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce('# dummy');
      mockExecAll(execError);

      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        { artifactError: { fileName: 'deno.lock', stderr: 'nope' } },
      ]);

      expect(fs.writeLocalFile).toHaveBeenCalledWith('.npmrc', '# dummy');
    });
  });

  it('depType tasks returns an error', async () => {
    const updateArtifact: UpdateArtifact<DenoManagerData> = {
      config: {},
      newPackageFileContent: '',
      packageFileName: '',
      updatedDeps: [
        { lockFiles: ['deno.lock'], depType: 'tasks', depName: 'dep1' },
      ],
    };
    const oldLock = Buffer.from('old');
    fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
    // Second read is .npmrc
    fs.readLocalFile.mockResolvedValueOnce(null);
    const newLock = Buffer.from('new');
    fs.readLocalFile.mockResolvedValueOnce(newLock as never);

    await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
      {
        artifactError: {
          fileName: 'deno.lock',
          stderr: `depType: "tasks", depName: "dep1" can't be updated with a lock file: "deno.lock"`,
        },
      },
    ]);
  });

  it('depType tasks.command returns an error', async () => {
    const updateArtifact: UpdateArtifact<DenoManagerData> = {
      config: {},
      newPackageFileContent: '',
      packageFileName: '',
      updatedDeps: [
        { lockFiles: ['deno.lock'], depType: 'tasks.command', depName: 'dep1' },
      ],
    };
    const oldLock = Buffer.from('old');
    fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
    // Second read is .npmrc
    fs.readLocalFile.mockResolvedValueOnce(null);
    const newLock = Buffer.from('new');
    fs.readLocalFile.mockResolvedValueOnce(newLock as never);

    await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
      {
        artifactError: {
          fileName: 'deno.lock',
          stderr: `depType: "tasks.command", depName: "dep1" can't be updated with a lock file: "deno.lock"`,
        },
      },
    ]);
  });

  it('supports lockFileMaintenance (without updated deps)', async () => {
    updateArtifact.updatedDeps = [];
    updateArtifact.config.lockFiles = ['deno.lock'];
    updateArtifact.config.isLockFileMaintenance = true;
    const oldLock = Buffer.from('old');
    fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
    // Second read is .npmrc
    fs.readLocalFile.mockResolvedValueOnce(null);
    const newLock = Buffer.from('new');
    fs.readLocalFile.mockResolvedValueOnce(newLock as never);
    const execSnapshots = mockExecAll();
    await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
      {
        file: {
          path: 'deno.lock',
          type: 'addition',
          contents: newLock,
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'deno install --frozen=false',
      },
    ]);
  });

  it('deno command execution', async () => {
    const updateArtifact: UpdateArtifact<DenoManagerData> = {
      config: {},
      newPackageFileContent: '',
      packageFileName: '',
      updatedDeps: [{ lockFiles: ['deno.lock'] }],
    };

    const oldLock = Buffer.from('old');
    fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
    // Second read is .npmrc
    fs.readLocalFile.mockResolvedValueOnce(null);
    const newLock = Buffer.from('new');
    fs.readLocalFile.mockResolvedValueOnce(newLock as never);
    const execSnapshots = mockExecAll();

    await updateArtifacts(updateArtifact);
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'deno install --frozen=false',
      },
    ]);
  });

  describe('in-range npm updates', () => {
    const update: UpdateArtifact<DenoManagerData> = {
      config: {},
      packageFileName: 'package.json',
      newPackageFileContent: '{"dependencies":{"picocolors":"^1.0.0"}}',
      updatedDeps: [
        {
          lockFiles: ['deno.lock'],
          datasource: 'npm',
          depName: 'picocolors',
          currentValue: '^1.0.0',
          newVersion: '1.1.0',
          isLockfileUpdate: true,
        },
      ],
    };

    function lock(specifiers: Record<string, string>): string {
      return JSON.stringify({ version: '5', specifiers });
    }

    it.each([
      '2.9.2',
      '^2.9.0',
      '>=2.0.0 <3.0.0',
      '2.9.2 || 2.9.3',
      '2.9.3-rc.1',
      '*',
      'not-a-range',
    ])('uses plain install for Deno constraint %s', async (deno) => {
      const before = Buffer.from(lock({ 'npm:picocolors@1': '1.0.0' }));
      fs.readLocalFile
        .mockResolvedValueOnce(before as never)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(before as never);
      const commands = mockExecAll();

      const result = await updateArtifacts({
        ...update,
        config: { constraints: { deno } },
      });

      expect(commands).toMatchObject([{ cmd: 'deno install --frozen=false' }]);
      expect(fs.writeLocalFile).not.toHaveBeenCalledWith(
        'deno.lock',
        expect.anything(),
      );
      expect(result).toBeNull();
    });

    it.each(['2.9.3', '^2.9.3', '>=2.9.3 <3.0.0', 'latest'])(
      'updates the lock for supported Deno constraint %s',
      async (deno) => {
        const before = Buffer.from(lock({ 'npm:picocolors@1': '1.0.0' }));
        const resolved = lock({ 'npm:picocolors@1': '1.1.0' });
        const generated = lock({
          'npm:picocolors@1': '1.1.0',
          'npm:picocolors@1.1.0': '1.1.0',
        });
        fs.readLocalFile
          .mockResolvedValueOnce(before as never)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(generated)
          .mockResolvedValueOnce(Buffer.from(resolved) as never);
        const commands = mockExecAll();

        const result = await updateArtifacts({
          ...update,
          config: { constraints: { deno } },
        });

        expect(commands).toMatchObject([
          {
            cmd: 'deno install --frozen=false --no-save --lockfile-only npm:picocolors@1.1.0',
          },
        ]);
        expect(fs.writeLocalFile).toHaveBeenCalledWith('deno.lock', resolved);
        expect(result).toEqual([
          {
            file: {
              path: 'deno.lock',
              type: 'addition',
              contents: Buffer.from(resolved),
            },
          },
        ]);
      },
    );

    it('updates the original range and removes only newly added exact roots', async () => {
      const existing = { 'npm:@scope/pkg@2.1.1': '2.1.1' };
      const before = lock({
        ...existing,
        'npm:picocolors@1': '1.0.0',
        'npm:@scope/pkg@2.1': '2.1.0',
      });
      const resolved = {
        ...existing,
        'npm:picocolors@1': '1.1.0',
        'npm:@scope/pkg@2.1': '2.1.1_peer@1.2.3',
      };
      const generated = lock({ ...resolved, 'npm:picocolors@1.1.0': '1.1.0' });
      fs.readLocalFile
        .mockResolvedValueOnce(Buffer.from(before) as never)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(generated)
        .mockResolvedValueOnce(Buffer.from(lock(resolved)) as never);
      const commands = mockExecAll();

      const result = await updateArtifacts({
        ...update,
        newPackageFileContent:
          '{"dependencies":{"picocolors":"^1.0.0","@scope/pkg":"~2.1.0"}}',
        updatedDeps: [
          ...update.updatedDeps,
          {
            ...update.updatedDeps[0],
            depName: '@scope/pkg',
            currentValue: '~2.1.0',
            newVersion: '2.1.1',
          },
          { datasource: 'npm', depName: 'other', newVersion: '3.0.0' },
        ],
      });

      expect(commands).toMatchObject([
        {
          cmd: 'deno install --frozen=false --no-save --lockfile-only npm:picocolors@1.1.0 npm:@scope/pkg@2.1.1',
        },
      ]);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(
        'deno.lock',
        lock(resolved),
      );
      expect(result).toEqual([
        {
          file: {
            path: 'deno.lock',
            type: 'addition',
            contents: Buffer.from(lock(resolved)),
          },
        },
      ]);
    });

    it.each([
      null,
      lock({ 'npm:picocolors@1': '1.0.0', 'npm:picocolors@1.1.0': '1.1.0' }),
      lock({ 'npm:picocolors@1': '1.1.1', 'npm:picocolors@1.1.0': '1.1.0' }),
    ])(
      'restores the original lock if the requested version was not resolved (%s)',
      async (generated) => {
        const before = Buffer.from(lock({ 'npm:picocolors@1': '1.0.0' }));
        fs.readLocalFile
          .mockResolvedValueOnce(before as never)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(generated);
        mockExecAll();

        const result = await updateArtifacts(update);

        expect(result).toMatchObject([
          { artifactError: { fileName: 'deno.lock' } },
        ]);
        expect(fs.writeLocalFile).toHaveBeenCalledWith('deno.lock', before);
      },
    );
  });

  describe('private registries', () => {
    it('should add private registries to deno install command allow-import option', async () => {
      const updateArtifact: UpdateArtifact<DenoManagerData> = {
        config: {
          isLockFileMaintenance: true,
          lockFiles: ['deno.lock'],
        },
        newPackageFileContent: '',
        packageFileName: '',
        updatedDeps: [],
      };
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      const newLock = Buffer.from('new');
      fs.readLocalFile.mockResolvedValueOnce(newLock as never);
      hostRules.add({
        token: 'some-token',
        hostType: 'npm',
        matchHost: 'https://private-registry.example',
      });
      const execSnapshots = mockExecAll();
      await expect(updateArtifacts(updateArtifact)).resolves.toEqual([
        {
          file: {
            path: 'deno.lock',
            type: 'addition',
            contents: newLock,
          },
        },
      ]);
      expect(execSnapshots).toMatchObject([
        {
          cmd: 'deno install --frozen=false --allow-import=deno.land:443,esm.sh:443,jsr.io:443,cdn.jsdelivr.net:443,raw.githubusercontent.com:443,gist.githubusercontent.com:443,private-registry.example',
        },
      ]);
    });

    it('quotes the allow-import list when a hostRule resolvedHost contains shell metacharacters', async () => {
      const updateArtifact: UpdateArtifact<DenoManagerData> = {
        config: {
          isLockFileMaintenance: true,
          lockFiles: ['deno.lock'],
        },
        newPackageFileContent: '',
        packageFileName: '',
        updatedDeps: [],
      };
      const oldLock = Buffer.from('old');
      fs.readLocalFile.mockResolvedValueOnce(oldLock as never);
      // Second read is .npmrc
      fs.readLocalFile.mockResolvedValueOnce(null);
      const newLock = Buffer.from('new');
      fs.readLocalFile.mockResolvedValueOnce(newLock as never);
      // hostRules can be set via a repo's own committed config, not only by a
      // trusted platform admin, so matchHost/resolvedHost aren't inherently
      // trusted. A bare (schemeless) matchHost is preserved verbatim as
      // resolvedHost when it doesn't parse as a URL.
      hostRules.add({
        token: 'some-token',
        hostType: 'npm',
        matchHost: 'x$(touch pwned)y',
      });
      const execSnapshots = mockExecAll();

      await updateArtifacts(updateArtifact);

      expect(execSnapshots).toMatchObject([
        {
          cmd: "deno install --frozen=false --allow-import='deno.land:443,esm.sh:443,jsr.io:443,cdn.jsdelivr.net:443,raw.githubusercontent.com:443,gist.githubusercontent.com:443,x$(touch pwned)y'",
        },
      ]);
    });
  });
});
