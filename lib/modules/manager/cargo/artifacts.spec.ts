import type { Stats } from 'node:fs';
import { codeBlock } from 'common-tags';
import upath from 'upath';
import { envMock, mockExecAll, mockExecSequence } from '~test/exec-util.ts';
import { hostRules } from '~test/host-rules.ts';
import { env, fs, git, partial } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import * as docker from '../../../util/exec/docker/index.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import { CrateDatasource } from '../../datasource/crate/index.ts';
import type { UpdateArtifactsConfig } from '../types.ts';
import * as cargo from './index.ts';

vi.mock('../../../util/exec/env.ts');
vi.mock('../../../util/http/index.ts');
vi.mock('../../../util/fs/index.ts');

process.env.CONTAINERBASE = 'true';

/** Returns `lockFiles` in order, and `cargoConfig` for the cargo config. */
function mockReadLocalFile(
  lockFiles: string[],
  cargoConfig: string | null = null,
): void {
  fs.readLocalFile.mockImplementation((file): Promise<any> =>
    Promise.resolve(
      file.startsWith('.cargo/') ? cargoConfig : (lockFiles.shift() ?? null),
    ),
  );
}
const config: UpdateArtifactsConfig = {};

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  // `join` fixes Windows CI
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/cache'),
  containerbaseDir: upath.join('/tmp/cache/containerbase'),
  dockerSidecarImage: 'ghcr.io/renovatebot/base-image',
  binarySource: 'global',
};

describe('modules/manager/cargo/artifacts', () => {
  beforeEach(() => {
    env.getChildProcessEnv.mockReturnValue(envMock.basic);
    GlobalConfig.set(adminConfig);
    docker.resetPrefetchedImages();
  });

  afterEach(() => {
    GlobalConfig.reset();
  });

  it('returns null if no Cargo.lock found', async () => {
    fs.statLocalFile.mockRejectedValue(new Error('not found!'));
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if updatedDeps is empty', async () => {
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [],
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if unchanged', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Current Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Current Cargo.lock');

    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace',
      },
    ]);
    // both are read as text, so equal content compares equal
    expect(fs.readLocalFile.mock.calls).toEqual([
      ['Cargo.lock', 'utf8'],
      ['Cargo.lock', 'utf8'],
    ]);
  });

  it('returns updated Cargo.lock', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.not.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace',
      },
    ]);
  });

  it('returns updated Cargo.lock with precise version update', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        packageName: 'dep1',
        lockedVersion: '1.0.0',
        newVersion: '1.0.1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      {
        cmd:
          'cargo update --config net.git-fetch-with-cli=true' +
          ' --manifest-path Cargo.toml' +
          ' --package dep1@1.0.0 --precise 1.0.1',
      },
      {
        cmd:
          'cargo update --config net.git-fetch-with-cli=true' +
          ' --manifest-path Cargo.toml' +
          ' --workspace',
      },
    ]);
  });

  it('skips precise update when manifest range has changed', async () => {
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'pprof',
        packageName: 'pprof',
        lockedVersion: '0.13.0',
        currentValue: '0.13',
        newVersion: '0.14.0',
        newValue: '0.14',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      {
        cmd:
          'cargo update --config net.git-fetch-with-cli=true' +
          ' --manifest-path Cargo.toml' +
          ' --workspace',
      },
    ]);
  });

  it('handles mixed deps where some have range changes and some do not', async () => {
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'pprof',
        packageName: 'pprof',
        lockedVersion: '0.13.0',
        currentValue: '0.13',
        newVersion: '0.14.0',
        newValue: '0.14',
        datasource: CrateDatasource.id,
      },
      {
        depName: 'serde',
        packageName: 'serde',
        lockedVersion: '1.0.0',
        newVersion: '1.0.1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      {
        cmd:
          'cargo update --config net.git-fetch-with-cli=true' +
          ' --manifest-path Cargo.toml' +
          ' --package serde@1.0.0 --precise 1.0.1',
      },
      {
        cmd:
          'cargo update --config net.git-fetch-with-cli=true' +
          ' --manifest-path Cargo.toml' +
          ' --workspace',
      },
    ]);
  });

  it('returns an artifact error when cargo update fails', async () => {
    const cmd =
      'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --package dep1@1.0.0 --precise 1.0.1';
    const execError = new ExecError('Exec error', {
      cmd,
      stdout: '',
      stderr: '',
      options: {},
    });
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll(execError);
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        packageName: 'dep1',
        lockedVersion: '1.0.0',
        newVersion: '1.0.1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      { artifactError: { fileName: 'Cargo.lock', stderr: 'Exec error' } },
    ]);
    expect(execSnapshots).toMatchObject([{ cmd }]);
  });

  it('returns updated Cargo.lock when a preceding dependency triggers an update in a later dependency', async () => {
    // Sometimes `cargo update` will fail when a preceding dependency update
    // causes another dependency to update. In this case we can no longer
    // reference the dependency by its old version, so we filter it out
    // and retry recursively.

    // mock updateArtifacts iter 1

    const lockfileOrig = `
      [[package]]
      name = "dep1"
      version = "1.0.0"

      [[package]]
      name = "dep2"
      version = "1.0.0"

      [[package]]
      name = "dep3"
      version = "1.0.0"
    `;

    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce(lockfileOrig);

    const workspaceCmd =
      'cargo update --config net.git-fetch-with-cli=true' +
      ' --manifest-path Cargo.toml --workspace';

    const packageDep1Cmd =
      'cargo update --config net.git-fetch-with-cli=true' +
      ' --manifest-path Cargo.toml' +
      ' --package dep1@1.0.0 --precise 1.0.1';

    const packageDep2Cmd =
      'cargo update --config net.git-fetch-with-cli=true' +
      ' --manifest-path Cargo.toml' +
      ' --package dep2@1.0.0 --precise 1.0.2';

    const packageDep3Cmd =
      'cargo update --config net.git-fetch-with-cli=true' +
      ' --manifest-path Cargo.toml' +
      ' --package dep3@1.0.0 --precise 1.0.3';

    const execSnapshots = mockExecSequence([
      // Iter 1: packageDep1Cmd (updates dep1 and dep2)
      { stdout: '', stderr: '' },
      // Iter 1: packageDep2Cmd (fails to update dep2 - updated by previous command)
      new ExecError('Exec error', {
        cmd: packageDep2Cmd,
        stdout: '',
        stderr: '... error: package ID specification ...',
        options: {},
      }),
      // Iter 2: packageDep3Cmd (updates dep3)
      { stdout: '', stderr: '' },
      // Iter 2: workspaceCmd
      { stdout: '', stderr: '' },
    ]);

    const lockfileAfterIter1 = `
      [[package]]
      name = "dep1"
      version = "1.0.1"

      [[package]]
      name = "dep2"
      version = "1.0.2"

      [[package]]
      name = "dep3"
      version = "1.0.0"
    `;

    fs.readLocalFile.mockResolvedValueOnce(lockfileAfterIter1);

    // mock updateArtifacts iter 2

    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce(lockfileAfterIter1);
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');

    // run updateArtifacts

    const updatedDeps = [
      {
        depName: 'dep1',
        packageName: 'dep1',
        lockedVersion: '1.0.0',
        newVersion: '1.0.1',
        datasource: CrateDatasource.id,
      },
      {
        depName: 'dep2',
        packageName: 'dep2',
        lockedVersion: '1.0.0',
        newVersion: '1.0.2',
        datasource: CrateDatasource.id,
      },
      {
        depName: 'dep3',
        packageName: 'dep3',
        lockedVersion: '1.0.0',
        newVersion: '1.0.3',
        datasource: CrateDatasource.id,
      },
    ];

    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);

    expect(execSnapshots.slice(0, 2)).toMatchObject([
      { cmd: packageDep1Cmd },
      { cmd: packageDep2Cmd },
    ]);

    expect(execSnapshots.slice(2, 4)).toMatchObject([
      { cmd: packageDep3Cmd },
      { cmd: workspaceCmd },
    ]);
  });

  it('returns updated Cargo.lock when there are no more dependencies to update', async () => {
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
  });

  it('updates Cargo.lock based on the packageName, when given', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'renamedDep1',
        packageName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.not.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace',
      },
    ]);
  });

  it('returns updated workspace Cargo.lock', async () => {
    fs.statLocalFile.mockRejectedValueOnce(
      new Error('crates/one/Cargo.lock not found'),
    );
    fs.statLocalFile.mockRejectedValueOnce(
      new Error('crates/Cargo.lock not found'),
    );
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());

    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'crates/one/Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.not.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path crates/one/Cargo.toml --workspace',
      },
    ]);
  });

  it('returns updated Cargo.lock for lockfile maintenance', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: {
          ...config,
          isLockFileMaintenance: true,
          constraints: { rust: '1.65.0' },
        },
      }),
    ).resolves.not.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml',
      },
    ]);
  });

  describe('with minimumReleaseAgePackageManagerSync', () => {
    it('passes the larger minimum release age to cargo for lockfile maintenance', async () => {
      fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
      git.getFile.mockResolvedValueOnce('Old Cargo.lock');
      const execSnapshots = mockExecAll();
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
      mockReadLocalFile(
        ['Old Cargo.lock', 'New Cargo.lock'],
        '[registry]\nglobal-min-publish-age = "1 week"\n',
      );
      await expect(
        cargo.updateArtifacts({
          packageFileName: 'Cargo.toml',
          updatedDeps: [],
          newPackageFileContent: '{}',
          config: {
            ...config,
            isLockFileMaintenance: true,
            minimumReleaseAge: '2 weeks',
            minimumReleaseAgePackageManagerSync: true,
          },
        }),
      ).resolves.not.toBeNull();
      expect(execSnapshots).toMatchObject([
        {
          cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml',
          options: {
            env: {
              CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE: '14 days',
              CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE: 'deny',
            },
          },
        },
      ]);
    });

    describe('precise updates', () => {
      const updatedDeps = [
        {
          manager: 'cargo',
          depName: 'dep1',
          packageName: 'dep1',
          lockedVersion: '1.0.0',
          newVersion: '1.0.1',
          datasource: CrateDatasource.id,
          minimumReleaseAgePackageManagerSync: true,
        },
      ];

      async function run(
        deps: Record<string, unknown>[],
        cargoConfig: string | null = null,
      ): Promise<ReturnType<typeof mockExecAll>> {
        fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
        git.getFile.mockResolvedValueOnce('Old Cargo.lock');
        const execSnapshots = mockExecAll();
        fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
        mockReadLocalFile(['Old Cargo.lock', 'New Cargo.lock'], cargoConfig);
        await expect(
          cargo.updateArtifacts({
            packageFileName: 'Cargo.toml',
            updatedDeps: deps,
            newPackageFileContent: '{}',
            config,
          }),
        ).resolves.not.toBeNull();
        return execSnapshots;
      }

      it.each`
        minimumReleaseAgeRepository | expected
        ${'36 hours'}               | ${'36 hours'}
        ${'90 minutes'}             | ${'90 minutes'}
        ${'90 seconds'}             | ${'90 seconds'}
        ${'1500 ms'}                | ${'2 seconds'}
        ${'1.1 hours'}              | ${'66 minutes'}
        ${'2.2 days'}               | ${'3168 minutes'}
      `(
        'passes minimumReleaseAgeRepository $minimumReleaseAgeRepository as $expected',
        async ({ minimumReleaseAgeRepository, expected }) => {
          const execSnapshots = await run([
            {
              ...updatedDeps[0],
              minimumReleaseAge: minimumReleaseAgeRepository,
              minimumReleaseAgeRepository,
            },
          ]);
          const env = {
            CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE: expected,
            CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE: 'deny',
          };
          expect(execSnapshots).toMatchObject([
            {
              cmd: expect.stringContaining('--precise 1.0.1'),
              options: { env },
            },
            { cmd: expect.stringContaining('--workspace'), options: { env } },
          ]);
        },
      );

      it('ignores a larger minimumReleaseAge from packageRules', async () => {
        const execSnapshots = await run([
          {
            ...updatedDeps[0],
            minimumReleaseAge: '2 weeks',
            minimumReleaseAgeRepository: '3 days',
          },
        ]);
        expect(execSnapshots[0].options?.env).toMatchObject({
          CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE: '3 days',
        });
      });

      it('leaves a larger global-min-publish-age of the cargo config to cargo', async () => {
        const execSnapshots = await run(
          [
            {
              ...updatedDeps[0],
              minimumReleaseAge: '1 week',
              minimumReleaseAgeExtracted: '1 week',
              minimumReleaseAgeRepository: '3 days',
            },
          ],
          '[registry]\nglobal-min-publish-age = "1 week"\n',
        );
        const env = execSnapshots[0].options?.env;
        expect(env).not.toHaveProperty('CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE');
        expect(env).not.toHaveProperty(
          'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
        );
        expect(fs.readLocalFile).toHaveBeenCalledWith('.cargo/config', 'utf8');
      });

      it('ignores the minimumReleaseAgeExtracted of the update', async () => {
        const execSnapshots = await run([
          {
            ...updatedDeps[0],
            minimumReleaseAgeExtracted: '1 week',
            minimumReleaseAgeRepository: '3 days',
          },
        ]);
        expect(execSnapshots[0].options?.env).toMatchObject({
          CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE: '3 days',
        });
      });

      it('passes nothing without minimumReleaseAgeRepository', async () => {
        const execSnapshots = await run([
          {
            ...updatedDeps[0],
            minimumReleaseAge: '3 days',
            minimumReleaseAgeExtracted: '1 week',
          },
        ]);
        expect(execSnapshots[0].options?.env).not.toHaveProperty(
          'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
        );
      });

      describe('crates with a smaller minimumReleaseAge', () => {
        const deps = [
          {
            ...updatedDeps[0],
            minimumReleaseAge: null,
            minimumReleaseAgeRepository: '7 days',
          },
        ];

        it('lowers the publish age and returns a notice', async () => {
          fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
          git.getFile.mockResolvedValueOnce('Old Cargo.lock');
          const execSnapshots = mockExecAll();
          fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
          mockReadLocalFile(['Old Cargo.lock', 'New Cargo.lock']);

          await expect(
            cargo.updateArtifacts({
              packageFileName: 'Cargo.toml',
              updatedDeps: deps,
              newPackageFileContent: '{}',
              config: { ...config, constraints: { rust: '1.100.0' } },
            }),
          ).resolves.toEqual([
            {
              file: {
                type: 'addition',
                path: 'Cargo.lock',
                contents: 'New Cargo.lock',
              },
              notice: {
                file: 'Cargo.lock',
                message: expect.stringContaining(
                  'Cargo checked no publish age instead of 7 days for this update, because the `minimumReleaseAge` of `dep1` is smaller.',
                ),
              },
            },
          ]);
          const env = execSnapshots[0].options?.env;
          expect(env).not.toHaveProperty(
            'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
          );
          expect(env).not.toHaveProperty(
            'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
          );
        });

        it('lowers the publish age without a notice before Rust 1.100.0', async () => {
          fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
          git.getFile.mockResolvedValueOnce('Old Cargo.lock');
          const execSnapshots = mockExecAll();
          fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
          mockReadLocalFile(['Old Cargo.lock', 'New Cargo.lock']);

          await expect(
            cargo.updateArtifacts({
              packageFileName: 'Cargo.toml',
              updatedDeps: [{ ...deps[0], minimumReleaseAge: '3 days' }],
              newPackageFileContent: '{}',
              config: { ...config, constraints: { rust: '1.99.0' } },
            }),
          ).resolves.toEqual([
            {
              file: {
                type: 'addition',
                path: 'Cargo.lock',
                contents: 'New Cargo.lock',
              },
            },
          ]);
          expect(execSnapshots[0].options?.env).toMatchObject({
            CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE: '3 days',
            CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE: 'deny',
          });
        });

        it('returns null for an unchanged lock file', async () => {
          fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
          git.getFile.mockResolvedValueOnce('Old Cargo.lock');
          mockExecAll();
          fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
          mockReadLocalFile(['Old Cargo.lock', 'Old Cargo.lock']);

          await expect(
            cargo.updateArtifacts({
              packageFileName: 'Cargo.toml',
              updatedDeps: deps,
              newPackageFileContent: '{}',
              config,
            }),
          ).resolves.toBeNull();
        });

        it('keeps the notice when it retries after a crate updated another one', async () => {
          const lockFileAfterFirstAttempt = codeBlock`
            [[package]]
            name = "dep1"
            version = "1.0.1"

            [[package]]
            name = "dep2"
            version = "1.0.2"
          `;
          fs.findLocalSiblingOrParent.mockResolvedValue('Cargo.lock');
          mockReadLocalFile([
            'Old Cargo.lock',
            lockFileAfterFirstAttempt,
            lockFileAfterFirstAttempt,
          ]);
          mockExecSequence([
            { stdout: '', stderr: '' },
            new ExecError('Exec error', {
              cmd: '',
              stdout: '',
              stderr: '... error: package ID specification ...',
              options: {},
            }),
          ]);

          const res = await cargo.updateArtifacts({
            packageFileName: 'Cargo.toml',
            updatedDeps: [
              ...deps,
              {
                ...deps[0],
                depName: 'dep2',
                packageName: 'dep2',
                newVersion: '1.0.2',
                minimumReleaseAge: '7 days',
              },
            ],
            newPackageFileContent: '{}',
            config: { ...config, constraints: { rust: '1.100.0' } },
          });

          expect(res).toEqual([
            {
              file: {
                type: 'addition',
                path: 'Cargo.lock',
                contents: lockFileAfterFirstAttempt,
              },
              notice: {
                file: 'Cargo.lock',
                message: expect.stringContaining(
                  'Cargo checked no publish age instead of 7 days for this update',
                ),
              },
            },
          ]);
        });
      });

      it('passes nothing for security updates', async () => {
        const execSnapshots = await run([
          {
            ...updatedDeps[0],
            isVulnerabilityAlert: true,
            minimumReleaseAgeExtracted: '1 week',
            minimumReleaseAgeRepository: '3 days',
          },
        ]);
        expect(execSnapshots[0].options?.env).not.toHaveProperty(
          'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
        );
        expect(execSnapshots[0].options?.env).not.toHaveProperty(
          'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
        );
      });
    });

    it('does not pass a minimum release age to cargo when none is configured', async () => {
      fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
      git.getFile.mockResolvedValueOnce('Old Cargo.lock');
      const execSnapshots = mockExecAll();
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
      fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
      fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
      await expect(
        cargo.updateArtifacts({
          packageFileName: 'Cargo.toml',
          updatedDeps: [],
          newPackageFileContent: '{}',
          config: {
            ...config,
            isLockFileMaintenance: true,
            minimumReleaseAgePackageManagerSync: true,
          },
        }),
      ).resolves.not.toBeNull();
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
      );
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
      );
    });
  });

  describe('without minimumReleaseAgePackageManagerSync', () => {
    const ages = {
      minimumReleaseAge: '2 weeks',
      minimumReleaseAgeExtracted: '1 week',
      minimumReleaseAgePackageManager: '3 days',
      minimumReleaseAgeRepository: '3 days',
    };

    it('passes no minimum release age to cargo for updates', async () => {
      fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
      git.getFile.mockResolvedValueOnce('Old Cargo.lock');
      const execSnapshots = mockExecAll();
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
      mockReadLocalFile(
        ['Old Cargo.lock', 'New Cargo.lock'],
        '[registry]\nglobal-min-publish-age = "1 day"\n',
      );

      await expect(
        cargo.updateArtifacts({
          packageFileName: 'Cargo.toml',
          updatedDeps: [
            {
              ...ages,
              manager: 'cargo',
              depName: 'dep1',
              packageName: 'dep1',
              lockedVersion: '1.0.0',
              newVersion: '1.0.1',
              datasource: CrateDatasource.id,
              minimumReleaseAge: null,
            },
          ],
          newPackageFileContent: '{}',
          config: { ...config, ...ages },
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'Cargo.lock',
            contents: 'New Cargo.lock',
          },
        },
      ]);

      expect(execSnapshots).toMatchObject([
        { cmd: expect.stringContaining('--precise 1.0.1') },
        { cmd: expect.stringContaining('--workspace') },
      ]);
      for (const { options } of execSnapshots) {
        expect(options?.env).not.toHaveProperty(
          'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
        );
        expect(options?.env).not.toHaveProperty(
          'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
        );
      }
      expect(fs.readLocalFile).not.toHaveBeenCalledWith(
        '.cargo/config',
        'utf8',
      );
    });

    it('passes no minimum release age to cargo for lockfile maintenance', async () => {
      fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
      git.getFile.mockResolvedValueOnce('Old Cargo.lock');
      const execSnapshots = mockExecAll();
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
      mockReadLocalFile(
        ['Old Cargo.lock', 'New Cargo.lock'],
        '[registry]\nglobal-min-publish-age = "1 day"\n',
      );

      await expect(
        cargo.updateArtifacts({
          packageFileName: 'Cargo.toml',
          updatedDeps: [],
          newPackageFileContent: '{}',
          config: { ...config, ...ages, isLockFileMaintenance: true },
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'Cargo.lock',
            contents: 'New Cargo.lock',
          },
        },
      ]);

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml',
        },
      ]);
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'CARGO_REGISTRY_GLOBAL_MIN_PUBLISH_AGE',
      );
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'CARGO_RESOLVER_INCOMPATIBLE_PUBLISH_AGE',
      );
      expect(fs.readLocalFile).not.toHaveBeenCalledWith(
        '.cargo/config',
        'utf8',
      );
    });
  });

  it('supports docker mode', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'docker pull ghcr.io/renovatebot/base-image' },
      {},
      {
        cmd:
          'docker run --rm --name=renovate_sidecar --label=renovate_child ' +
          '-v "/tmp/github/some/repo":"/tmp/github/some/repo" ' +
          '-v "/tmp/cache":"/tmp/cache" ' +
          '-e CI ' +
          '-e CONTAINERBASE_CACHE_DIR ' +
          '-w "/tmp/github/some/repo" ' +
          'ghcr.io/renovatebot/base-image ' +
          "bash -l -c '" +
          'install-tool rust 1.65.0' +
          ' && ' +
          'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace' +
          "'",
        options: {
          cwd: '/tmp/github/some/repo',
          env: {
            CONTAINERBASE_CACHE_DIR: '/tmp/cache/containerbase',
          },
        },
      },
    ]);
  });

  it('supports docker mode with credentials', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    hostRules.add({
      token: 'some-token',
      hostType: 'github',
      matchHost: 'api.github.com',
    });
    hostRules.add({
      token: 'some-other-token',
      matchHost: 'https://gitea.com',
    });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'docker pull ghcr.io/renovatebot/base-image' },
      {},
      {
        cmd:
          'docker run --rm --name=renovate_sidecar --label=renovate_child ' +
          '-v "/tmp/github/some/repo":"/tmp/github/some/repo" ' +
          '-v "/tmp/cache":"/tmp/cache" ' +
          '-e CI ' +
          '-e GIT_CONFIG_KEY_0 ' +
          '-e GIT_CONFIG_VALUE_0 ' +
          '-e GIT_CONFIG_KEY_1 ' +
          '-e GIT_CONFIG_VALUE_1 ' +
          '-e GIT_CONFIG_KEY_2 ' +
          '-e GIT_CONFIG_VALUE_2 ' +
          '-e GIT_CONFIG_COUNT ' +
          '-e GIT_CONFIG_KEY_3 ' +
          '-e GIT_CONFIG_VALUE_3 ' +
          '-e GIT_CONFIG_KEY_4 ' +
          '-e GIT_CONFIG_VALUE_4 ' +
          '-e GIT_CONFIG_KEY_5 ' +
          '-e GIT_CONFIG_VALUE_5 ' +
          '-e CONTAINERBASE_CACHE_DIR ' +
          '-w "/tmp/github/some/repo" ' +
          'ghcr.io/renovatebot/base-image ' +
          "bash -l -c '" +
          'install-tool rust 1.65.0' +
          ' && ' +
          'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace' +
          "'",
        options: {
          cwd: '/tmp/github/some/repo',
          env: {
            CONTAINERBASE_CACHE_DIR: '/tmp/cache/containerbase',
            GIT_CONFIG_COUNT: '6',
            GIT_CONFIG_KEY_0:
              'url.https://x-access-token:some-token@github.com/.insteadOf',
            GIT_CONFIG_KEY_1:
              'url.https://x-access-token:some-token@github.com/.insteadOf',
            GIT_CONFIG_KEY_2:
              'url.https://x-access-token:some-token@github.com/.insteadOf',
            GIT_CONFIG_KEY_3:
              'url.https://some-other-token:x-oauth-basic@gitea.com/.insteadOf',
            GIT_CONFIG_KEY_4:
              'url.https://some-other-token:x-oauth-basic@gitea.com/.insteadOf',
            GIT_CONFIG_KEY_5:
              'url.https://some-other-token:x-oauth-basic@gitea.com/.insteadOf',
            GIT_CONFIG_VALUE_0: 'ssh://git@github.com/',
            GIT_CONFIG_VALUE_1: 'git@github.com:',
            GIT_CONFIG_VALUE_2: 'https://github.com/',
            GIT_CONFIG_VALUE_3: 'ssh://git@gitea.com/',
            GIT_CONFIG_VALUE_4: 'git@gitea.com:',
            GIT_CONFIG_VALUE_5: 'https://gitea.com/',
          },
        },
      },
    ]);
  });

  it('supports docker mode with many credentials', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    hostRules.add({
      token: 'some-token',
      matchHost: 'api.github.com',
      hostType: 'github',
    });
    hostRules.add({
      token: 'some-enterprise-token',
      matchHost: 'github.enterprise.com',
      hostType: 'github',
    });
    hostRules.add({
      token: 'some-gitlab-token',
      matchHost: 'gitlab.enterprise.com',
      hostType: 'gitlab',
    });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          options: expect.objectContaining({
            env: expect.objectContaining({
              GIT_CONFIG_COUNT: '9',
              GIT_CONFIG_KEY_0:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_3:
                'url.https://x-access-token:some-enterprise-token@github.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_4:
                'url.https://x-access-token:some-enterprise-token@github.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_5:
                'url.https://x-access-token:some-enterprise-token@github.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_6:
                'url.https://gitlab-ci-token:some-gitlab-token@gitlab.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_7:
                'url.https://gitlab-ci-token:some-gitlab-token@gitlab.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_8:
                'url.https://gitlab-ci-token:some-gitlab-token@gitlab.enterprise.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@github.com/',
              GIT_CONFIG_VALUE_1: 'git@github.com:',
              GIT_CONFIG_VALUE_2: 'https://github.com/',
              GIT_CONFIG_VALUE_3: 'ssh://git@github.enterprise.com/',
              GIT_CONFIG_VALUE_4: 'git@github.enterprise.com:',
              GIT_CONFIG_VALUE_5: 'https://github.enterprise.com/',
              GIT_CONFIG_VALUE_6: 'ssh://git@gitlab.enterprise.com/',
              GIT_CONFIG_VALUE_7: 'git@gitlab.enterprise.com:',
              GIT_CONFIG_VALUE_8: 'https://gitlab.enterprise.com/',
            }),
          }),
        }),
      ]),
    );
  });

  it('supports docker mode and ignores non git credentials', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    hostRules.add({
      token: 'some-token',
      matchHost: 'api.github.com',
      hostType: 'github',
    });
    hostRules.add({
      token: 'some-enterprise-token',
      matchHost: 'github.enterprise.com',
      hostType: 'npm',
    });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          options: expect.objectContaining({
            env: expect.objectContaining({
              GIT_CONFIG_COUNT: '3',
              GIT_CONFIG_KEY_0:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@github.com/',
              GIT_CONFIG_VALUE_1: 'git@github.com:',
              GIT_CONFIG_VALUE_2: 'https://github.com/',
            }),
          }),
        }),
      ]),
    );
  });

  it('supports docker mode with Cargo specific credential', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    hostRules.add({
      token: 'some-token',
      matchHost: 'api.github.com',
      hostType: 'github',
    });
    hostRules.add({
      token: 'some-enterprise-token-cargo',
      matchHost: 'github.enterprise.com',
      hostType: 'cargo',
    });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          options: expect.objectContaining({
            env: expect.objectContaining({
              GIT_CONFIG_COUNT: '6',
              GIT_CONFIG_KEY_0:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://x-access-token:some-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_3:
                'url.https://x-access-token:some-enterprise-token-cargo@github.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_4:
                'url.https://x-access-token:some-enterprise-token-cargo@github.enterprise.com/.insteadOf',
              GIT_CONFIG_KEY_5:
                'url.https://x-access-token:some-enterprise-token-cargo@github.enterprise.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@github.com/',
              GIT_CONFIG_VALUE_1: 'git@github.com:',
              GIT_CONFIG_VALUE_2: 'https://github.com/',
              GIT_CONFIG_VALUE_3: 'ssh://git@github.enterprise.com/',
              GIT_CONFIG_VALUE_4: 'git@github.enterprise.com:',
              GIT_CONFIG_VALUE_5: 'https://github.enterprise.com/',
            }),
          }),
        }),
      ]),
    );
  });

  it('supports docker mode with crate git index credential', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
    hostRules.add({
      token: 'some-crate-token',
      matchHost: 'git.example.com',
      hostType: CrateDatasource.id,
    });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          options: expect.objectContaining({
            env: expect.objectContaining({
              GIT_CONFIG_COUNT: '3',
              GIT_CONFIG_KEY_0:
                'url.https://ssh:some-crate-token@git.example.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://git:some-crate-token@git.example.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://some-crate-token@git.example.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@git.example.com/',
              GIT_CONFIG_VALUE_1: 'git@git.example.com:',
              GIT_CONFIG_VALUE_2: 'https://git.example.com/',
            }),
          }),
        }),
      ]),
    );
  });

  it('supports install mode', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, constraints: { rust: '1.65.0' } },
      }),
    ).resolves.toEqual([
      {
        file: {
          contents: 'New Cargo.lock',
          path: 'Cargo.lock',
          type: 'addition',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'install-tool rust 1.65.0',
        options: {
          cwd: '/tmp/github/some/repo',
          env: {
            CONTAINERBASE_CACHE_DIR: '/tmp/cache/containerbase',
          },
        },
      },
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace',
        options: {
          cwd: '/tmp/github/some/repo',
          env: {
            CONTAINERBASE_CACHE_DIR: '/tmp/cache/containerbase',
          },
        },
      },
    ]);
  });

  it('falls back to the extracted rust constraint', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    git.getFile.mockResolvedValueOnce('Old Cargo.lock');
    const execSnapshots = mockExecAll();
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config: { ...config, extractedConstraints: { rust: '1.65.0' } },
      }),
    ).resolves.not.toBeNull();
    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool rust 1.65.0' },
      {
        cmd: 'cargo update --config net.git-fetch-with-cli=true --manifest-path Cargo.toml --workspace',
      },
    ]);
  });

  it('catches errors', async () => {
    fs.statLocalFile.mockResolvedValueOnce(partial<Stats>());
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
    fs.readLocalFile.mockResolvedValueOnce('Current Cargo.lock');
    fs.writeLocalFile.mockImplementationOnce(() => {
      throw new Error('not found');
    });
    const updatedDeps = [
      {
        depName: 'dep1',
        datasource: CrateDatasource.id,
      },
    ];
    await expect(
      cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps,
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      { artifactError: { fileName: 'Cargo.lock', stderr: 'not found' } },
    ]);
  });

  describe('with toolSettings.minimumReleaseAgeExcludeSecurityUpdates', () => {
    const allowFlag = ` --config 'resolver.incompatible-publish-age="allow"'`;
    const excludeConfig: UpdateArtifactsConfig = {
      toolSettings: { minimumReleaseAgeExcludeSecurityUpdates: true },
    };

    function mockLockFiles(): ReturnType<typeof mockExecAll> {
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('Cargo.lock');
      fs.readLocalFile.mockResolvedValueOnce('Old Cargo.lock');
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockResolvedValueOnce('New Cargo.lock');
      return execSnapshots;
    }

    it('turns off the publish age check only for the precise update of a security update', async () => {
      const execSnapshots = mockLockFiles();

      await cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [
          {
            depName: 'dep1',
            packageName: 'dep1',
            lockedVersion: '1.0.0',
            newVersion: '1.0.1',
            datasource: CrateDatasource.id,
            isVulnerabilityAlert: true,
          },
          {
            depName: 'dep2',
            packageName: 'dep2',
            lockedVersion: '2.0.0',
            newVersion: '2.0.1',
            datasource: CrateDatasource.id,
          },
        ],
        newPackageFileContent: '{}',
        config: excludeConfig,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd:
            `cargo update --config net.git-fetch-with-cli=true${allowFlag}` +
            ' --manifest-path Cargo.toml' +
            ' --package dep1@1.0.0 --precise 1.0.1',
        },
        {
          cmd:
            'cargo update --config net.git-fetch-with-cli=true' +
            ' --manifest-path Cargo.toml' +
            ' --package dep2@2.0.0 --precise 2.0.1',
        },
        {
          cmd:
            'cargo update --config net.git-fetch-with-cli=true' +
            ' --manifest-path Cargo.toml' +
            ' --workspace',
        },
      ]);
    });

    it('turns off the publish age check for the workspace update of a security update with a changed range', async () => {
      const execSnapshots = mockLockFiles();

      await cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [
          {
            depName: 'dep1',
            packageName: 'dep1',
            lockedVersion: '1.0.0',
            currentValue: '1.0.0',
            newVersion: '1.1.0',
            newValue: '1.1.0',
            datasource: CrateDatasource.id,
            isVulnerabilityAlert: true,
          },
        ],
        newPackageFileContent: '{}',
        config: excludeConfig,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd:
            `cargo update --config net.git-fetch-with-cli=true${allowFlag}` +
            ' --manifest-path Cargo.toml' +
            ' --workspace',
        },
      ]);
    });

    it('turns off the publish age check for the workspace update of a security update without a locked version', async () => {
      const execSnapshots = mockLockFiles();

      await cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [
          {
            depName: 'dep1',
            packageName: 'dep1',
            newVersion: '1.0.1',
            datasource: CrateDatasource.id,
            isVulnerabilityAlert: true,
          },
        ],
        newPackageFileContent: '{}',
        config: excludeConfig,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd:
            `cargo update --config net.git-fetch-with-cli=true${allowFlag}` +
            ' --manifest-path Cargo.toml' +
            ' --workspace',
        },
      ]);
    });

    it('keeps the publish age check for security updates of other datasources', async () => {
      const execSnapshots = mockLockFiles();

      await cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [
          {
            depName: 'dep1',
            packageName: 'dep1',
            newVersion: '1.0.1',
            datasource: 'git-tags',
            isVulnerabilityAlert: true,
          },
        ],
        newPackageFileContent: '{}',
        config: excludeConfig,
      });

      expect(execSnapshots).toMatchObject([
        { cmd: expect.not.stringContaining('incompatible-publish-age') },
      ]);
    });

    it('keeps the publish age check if the option is disabled', async () => {
      const execSnapshots = mockLockFiles();

      await cargo.updateArtifacts({
        packageFileName: 'Cargo.toml',
        updatedDeps: [
          {
            depName: 'dep1',
            packageName: 'dep1',
            lockedVersion: '1.0.0',
            newVersion: '1.0.1',
            datasource: CrateDatasource.id,
            isVulnerabilityAlert: true,
          },
        ],
        newPackageFileContent: '{}',
        config,
      });

      expect(execSnapshots).toMatchObject([
        { cmd: expect.not.stringContaining('incompatible-publish-age') },
        { cmd: expect.not.stringContaining('incompatible-publish-age') },
      ]);
    });
  });
});
