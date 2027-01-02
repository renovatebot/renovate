import type { DirectoryResult } from 'tmp-promise';
import tmp from 'tmp-promise';
import { mockExecAll } from '~test/exec-util.ts';
import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import { setCustomEnv } from '../../../util/env.ts';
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

    describe('minimumReleaseAge', () => {
      const install = 'deno install --frozen=false';
      const upgrade = {
        manager: 'deno',
        datasource: 'npm',
        lockFiles: ['deno.lock'],
        minimumReleaseAgePackageManagerSync: true,
        minimumReleaseAgeRepository: '90 seconds',
        minimumReleaseAge: '90 seconds',
      };
      const artifact: UpdateArtifact<DenoManagerData> = {
        config: {},
        newPackageFileContent: '{}',
        packageFileName: 'sub/deno.json',
        updatedDeps: [upgrade],
      };

      afterEach(() => setCustomEnv({}));

      async function run(
        input = artifact,
        stdout = 'deno 2.5.5 (stable, release)\nv8 14.0.365.5',
        files: Record<string, string> = {},
      ): Promise<string[]> {
        const contents: Record<string, string> = {
          'deno.lock': 'old',
          [input.packageFileName]: input.newPackageFileContent,
          ...files,
        };
        fs.readLocalFile.mockImplementation((path) =>
          Promise.resolve(contents[path] ?? null),
        );
        const commands = mockExecAll({ stdout, stderr: '' });

        await updateArtifacts(input);

        return commands.map(({ cmd }) => cmd);
      }

      it.each`
        stdout                   | expected
        ${'deno 2.5.4'}          | ${install}
        ${'unknown'}             | ${install}
        ${'deno 2.5.5 (stable)'} | ${`${install} --minimum-dependency-age=2`}
        ${'deno 2.9.0'}          | ${`${install} --minimum-dependency-age=1440`}
      `(
        'checks the actual version ($stdout) and rounds up to minutes',
        async ({ stdout, expected }) => {
          const commands = await run(artifact, stdout);

          expect(commands).toEqual(['deno --version', expected]);
        },
      );

      it.each(['0 days', '-1 hour', 'invalid'])(
        'skips the version check for %s',
        async (minimumReleaseAge) => {
          const commands = await run({
            ...artifact,
            updatedDeps: [
              { ...upgrade, minimumReleaseAgeRepository: minimumReleaseAge },
            ],
          });

          expect(commands).toEqual([install]);
        },
      );

      it('uses the update age without package manager sync', async () => {
        const commands = await run({
          ...artifact,
          config: {
            minimumReleaseAge: '1 day',
            minimumReleaseAgePackageManager: '7 days',
          },
          updatedDeps: [{ lockFiles: ['deno.lock'] }],
        });

        expect(commands).toEqual([
          'deno --version',
          `${install} --minimum-dependency-age=1440`,
        ]);
      });

      it.each(['npm', 'jsr'])(
        'honors a shorter package rule for %s',
        async (datasource) => {
          const commands = await run({
            ...artifact,
            updatedDeps: [
              { ...upgrade, datasource, minimumReleaseAge: '45 seconds' },
            ],
          });

          expect(commands).toEqual([
            'deno --version',
            `${install} --minimum-dependency-age=1`,
          ]);
        },
      );

      it('leaves a package rule exemption of zero to Deno', async () => {
        const commands = await run({
          ...artifact,
          updatedDeps: [{ ...upgrade, minimumReleaseAge: null }],
        });

        expect(commands).toEqual([install]);
      });

      it('uses the synchronized minimum age for lock file maintenance', async () => {
        const commands = await run(
          {
            ...artifact,
            config: {
              isLockFileMaintenance: true,
              lockFiles: ['deno.lock'],
              minimumReleaseAge: '2 days',
              minimumReleaseAgePackageManagerSync: true,
              minimumReleaseAgePackageManager: '3 days',
            },
            updatedDeps: [],
          },
          'deno 2.9.0',
        );

        expect(commands).toEqual([
          'deno --version',
          `${install} --minimum-dependency-age=4320`,
        ]);
      });

      it.each([true, false])(
        'skips security updates when sync is %s',
        async (minimumReleaseAgePackageManagerSync) => {
          const commands = await run({
            ...artifact,
            config: { minimumReleaseAge: '3 days' },
            updatedDeps: [
              {
                ...upgrade,
                minimumReleaseAgePackageManagerSync,
                isVulnerabilityAlert: true,
              },
            ],
          });

          expect(commands).toEqual([install]);
        },
      );

      it.each`
        file               | content
        ${'sub/deno.json'} | ${'{"minimumDependencyAge": 720}'}
        ${'deno.jsonc'}    | ${'{ /* workspace */ "minimumDependencyAge": { "age": "P7D" } }'}
        ${'deno.json'}     | ${'invalid'}
      `(
        'defers to a stronger or unknown policy in $file',
        async ({ file, content }) => {
          const commands = await run(artifact, undefined, { [file]: content });

          expect(commands).toEqual(['deno --version', install]);
        },
      );

      it.each`
        stdout          | npmrc                                     | expected
        ${'deno 2.7.0'} | ${'min-release-age=7'}                    | ${`${install} --minimum-dependency-age=2`}
        ${'deno 2.8.0'} | ${'min-release-age=7'}                    | ${install}
        ${'deno 2.8.0'} | ${'registry=https://registry.npmjs.org/'} | ${`${install} --minimum-dependency-age=2`}
      `(
        'checks .npmrc support in $stdout with $npmrc',
        async ({ stdout, npmrc, expected }) => {
          const commands = await run(artifact, stdout, { '.npmrc': npmrc });

          expect(commands).toEqual(['deno --version', expected]);
        },
      );

      it('raises a smaller numeric age from deno.json', async () => {
        const commands = await run({
          ...artifact,
          newPackageFileContent: '{"minimumDependencyAge": 1}',
        });

        expect(commands).toEqual([
          'deno --version',
          `${install} --minimum-dependency-age=2`,
        ]);
      });

      it.each`
        content                            | expected
        ${'{}'}                            | ${`${install} --minimum-dependency-age=1440`}
        ${'{"minimumDependencyAge": 0}'}   | ${`${install} --minimum-dependency-age=180`}
        ${'{"minimumDependencyAge": 60}'}  | ${`${install} --minimum-dependency-age=180`}
        ${'{"minimumDependencyAge": 720}'} | ${install}
      `(
        'applies the Deno 2.9 default only when no age is set in $content',
        async ({ content, expected }) => {
          const commands = await run(
            {
              ...artifact,
              config: { minimumReleaseAge: '3 hours' },
              updatedDeps: [{ lockFiles: ['deno.lock'] }],
              newPackageFileContent: content,
            },
            'deno 2.9.0',
          );

          expect(commands).toEqual(['deno --version', expected]);
        },
      );

      it('respects the Deno config that refers to an import map', async () => {
        const commands = await run(
          {
            ...artifact,
            packageFileName: 'maps/import_map.json',
            updatedDeps: [
              {
                ...upgrade,
                managerData: { importMapReferrer: 'sub/deno.json' },
              },
            ],
          },
          undefined,
          { 'sub/deno.json': '{"minimumDependencyAge": 720}' },
        );

        expect(commands).toEqual(['deno --version', install]);
      });

      it('does not override an age in the environment', async () => {
        setCustomEnv({ NPM_CONFIG_MIN_RELEASE_AGE: '3' });

        const commands = await run(artifact, 'deno 2.9.0');

        expect(commands).toEqual(['deno --version', install]);
      });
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
