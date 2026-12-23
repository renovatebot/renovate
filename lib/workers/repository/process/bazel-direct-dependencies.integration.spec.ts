import { codeBlock } from 'common-tags';
import type { DirectoryResult } from 'tmp-promise';
import { dir } from 'tmp-promise';
import * as httpMock from '~test/http-mock.ts';
import { git, partial } from '~test/util.ts';
import { getConfig } from '../../../config/defaults.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type { RenovateConfig } from '../../../config/types.ts';
import { BazelDatasource } from '../../../modules/datasource/bazel/index.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import { exec } from '../../../util/exec/index.ts';
import { readLocalFile, writeLocalFile } from '../../../util/fs/index.ts';
import type { StatusResult } from '../../../util/git/types.ts';
import type { BranchConfig } from '../../types.ts';
import { getManagerPackageFiles } from '../extract/manager-files.ts';
import { getUpdatedPackageFiles } from '../update/branch/get-updated.ts';
import { lookup } from './extract-update.ts';

vi.mock('../../../util/exec/index.ts');

const moduleFile = 'MODULE.bazel';
const lockFile = 'MODULE.bazel.lock';
const original = {
  rules_alpha: '1.0.0',
  rules_beta: '1.0.0',
  rules_shared: '1.0.0',
};
const oldLock = '{"lockFileVersion": 18}';
const generate = 'bazel mod deps --lockfile_mode=update';
const probe =
  'bazel mod deps "<root>" --output=json --verbose --depth=1 --check_direct_dependencies=warning --lockfile_mode=off';
const success = { stdout: '', stderr: '' };

function manifest(versions = original): string {
  return codeBlock`
    bazel_dep(name = "rules_alpha", version = "${versions.rules_alpha}")
    bazel_dep(name = "rules_beta", version = "${versions.rules_beta}")
    bazel_dep(name = "rules_shared", version = "${versions.rules_shared}")
  `;
}

describe('workers/repository/process/bazel-direct-dependencies.integration', () => {
  let tempDir: DirectoryResult;
  let config: RenovateConfig;
  const runBazel = vi.mocked(exec);

  beforeEach(async () => {
    tempDir = await dir({ unsafeCleanup: true });
    GlobalConfig.set({
      localDir: tempDir.path,
      cacheDir: tempDir.path,
      allowedUnsafeExecutions: ['bazelModDeps'],
    });
    config = {
      ...getConfig(),
      baseBranch: 'main',
      errors: [],
      warnings: [],
      semanticCommits: 'disabled',
      rebaseWhen: 'conflicted',
    };
    await writeLocalFile(moduleFile, manifest());
    await writeLocalFile(lockFile, oldLock);
    git.getFile.mockImplementation(async (file) => {
      return await readLocalFile(file, 'utf8');
    });
    git.getCommitMessages.mockResolvedValue([]);
    git.getRepoStatus.mockResolvedValue(
      partial<StatusResult>({ modified: [] }),
    );
    httpMock
      .scope(BazelDatasource.bazelCentralRepoUrl)
      .persist()
      .get('/modules/rules_alpha/metadata.json')
      .reply(200, { versions: ['1.0.0', '1.1.0'] })
      .get('/modules/rules_beta/metadata.json')
      .reply(200, { versions: ['1.0.0', '1.1.0'] })
      .get('/modules/rules_shared/metadata.json')
      .reply(200, { versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0'] });
  });

  afterEach(async () => {
    GlobalConfig.reset();
    await tempDir.cleanup();
  });

  async function findBranches(): Promise<BranchConfig[]> {
    const files = await getManagerPackageFiles({
      enabled: true,
      manager: 'bazel-module',
      fileList: [moduleFile],
    });
    const { branches } = await lookup(config, { 'bazel-module': files! });
    return branches;
  }

  function simulateMismatch(selectedSharedVersion: string): void {
    runBazel
      .mockRejectedValueOnce(
        new ExecError('Direct dependency check failed.', {
          cmd: generate,
          options: {},
          stdout: '',
          stderr: 'ERROR: Direct dependency check failed.\n',
          exitCode: 37,
        }),
      )
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          key: '<root>',
          root: true,
          dependencies: [
            {
              name: 'rules_shared',
              originalVersion: original.rules_shared,
              version: selectedSharedVersion,
            },
          ],
        }),
        stderr: 'WARNING: Direct dependency check failed.',
      });
  }

  it.each`
    primary          | floor      | lock
    ${'rules_alpha'} | ${'1.1.0'} | ${'{"lockFileVersion": 18, "registryFileHashes": {}}'}
    ${'rules_beta'}  | ${'1.2.0'} | ${oldLock}
  `(
    'repairs $primary and leaves the later shared release independent',
    async ({ primary, floor, lock }) => {
      const branches = await findBranches();
      const branch = branches.find(({ depName }) => depName === primary)!;
      const expected = manifest({
        ...original,
        [primary]: '1.1.0',
        rules_shared: floor,
      });
      simulateMismatch(floor);
      runBazel.mockImplementationOnce(async () => {
        await expect(readLocalFile(moduleFile, 'utf8')).resolves.toEqual(
          expected,
        );
        await writeLocalFile(lockFile, lock);
        return success;
      });

      const result = await getUpdatedPackageFiles(branch);

      expect(runBazel.mock.calls.map(([command]) => command)).toEqual([
        generate,
        probe,
        generate,
      ]);
      expect(result).toMatchObject({
        artifactsRefreshed: true,
        artifactErrors: [],
        updatedPackageFiles: [
          { type: 'addition', path: moduleFile, contents: expected },
        ],
        updatedArtifacts:
          lock === oldLock
            ? []
            : [{ type: 'addition', path: lockFile, contents: lock }],
        artifactNotices: [
          {
            file: moduleFile,
            message: `Bazel selected these direct dependency versions to satisfy the dependency graph:\n\n- \`rules_shared\` from \`1.0.0\` to \`${floor}\``,
          },
        ],
      });
      expect(new Set(branches.map((entry) => entry.branchName)).size).toBe(3);
      expect(branches.map(({ upgrades }) => upgrades)).toEqual(
        expect.arrayContaining([
          [
            expect.objectContaining({
              depName: 'rules_alpha',
              newValue: '1.1.0',
            }),
          ],
          [
            expect.objectContaining({
              depName: 'rules_beta',
              newValue: '1.1.0',
            }),
          ],
          [
            expect.objectContaining({
              depName: 'rules_shared',
              newValue: '1.3.0',
            }),
          ],
        ]),
      );
    },
  );

  it('rejects the graph version excluded by the shared dependency rule', async () => {
    config.packageRules = [
      {
        matchPackageNames: ['rules_shared'],
        allowedVersions: '1.3.0',
      },
    ];
    const branches = await findBranches();
    const branch = branches.find(({ depName }) => depName === 'rules_alpha')!;
    simulateMismatch('1.1.0');

    const result = await getUpdatedPackageFiles(branch);

    expect(runBazel.mock.calls.map(([command]) => command)).toEqual([
      generate,
      probe,
    ]);
    expect(result.artifactsRefreshed).toBeUndefined();
    expect(result).toMatchObject({
      artifactErrors: [
        { fileName: lockFile, stderr: 'Direct dependency check failed.' },
      ],
      artifactNotices: [],
      updatedArtifacts: [],
      updatedPackageFiles: [
        {
          path: moduleFile,
          contents: manifest({ ...original, rules_alpha: '1.1.0' }),
        },
      ],
    });
    await expect(readLocalFile(lockFile, 'utf8')).resolves.toEqual(oldLock);
  });

  it.each`
    allowed  | skip
    ${false} | ${false}
    ${true}  | ${true}
  `(
    'does not report a refresh with allowed=$allowed and skip=$skip',
    async ({ allowed, skip }) => {
      GlobalConfig.set({
        ...GlobalConfig.get(),
        allowedUnsafeExecutions: allowed ? ['bazelModDeps'] : [],
      });
      config.skipArtifactsUpdate = skip;
      const branches = await findBranches();
      const branch = branches.find(({ depName }) => depName === 'rules_alpha')!;

      const result = await getUpdatedPackageFiles(branch);

      expect(runBazel).not.toHaveBeenCalled();
      expect(result.artifactsRefreshed).toBeUndefined();
    },
  );

  it('reports a fresh ordinary generation with an unchanged lockfile', async () => {
    const branches = await findBranches();
    const branch = branches.find(({ depName }) => depName === 'rules_alpha')!;
    runBazel.mockResolvedValueOnce(success);

    const result = await getUpdatedPackageFiles(branch);

    expect(runBazel.mock.calls.map(([command]) => command)).toEqual([generate]);
    expect(result).toMatchObject({
      artifactsRefreshed: true,
      updatedArtifacts: [],
      artifactErrors: [],
      artifactNotices: [],
    });
  });
});
