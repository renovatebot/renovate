import { codeBlock } from 'common-tags';
import upath from 'upath';
import {
  envMock,
  exec,
  mockExecAll,
  mockExecSequence,
} from '~test/exec-util.ts';
import { env, fs, git, logger, partial } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import {
  CONFIG_VALIDATION,
  PLATFORM_RATE_LIMIT_EXCEEDED,
  REPOSITORY_CHANGED,
  TEMPORARY_ERROR,
} from '../../../constants/error-messages.ts';
import { ExternalHostError } from '../../../types/errors/external-host-error.ts';
import * as docker from '../../../util/exec/docker/index.ts';
import { ExecError } from '../../../util/exec/exec-error.ts';
import type { StatusResult } from '../../../util/git/types.ts';
import type { UpdateArtifact, UpdateArtifactsResult } from '../types.ts';
import { updateBazelLockfile } from './lockfile.ts';

vi.mock('../../../util/exec/env.ts');
vi.mock('../../../util/fs/index.ts');

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  allowedUnsafeExecutions: ['bazelModDeps'],
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/cache'),
  containerbaseDir: upath.join('/tmp/cache/containerbase'),
  binarySource: 'global',
};

const moduleFile = 'nested/MODULE.bazel';
const lockFile = 'nested/MODULE.bazel.lock';
const generateCommand = 'bazel mod deps --lockfile_mode=update';
const probeCommand =
  'bazel mod deps "<root>" --output=json --verbose --depth=1 --check_direct_dependencies=warning --lockfile_mode=off';
const candidate = codeBlock`
  bazel_dep(name = "gazelle", version = "0.55.0")
  bazel_dep(name = "platforms", version = "1.0.0")
  bazel_dep(name = "rules_cc", version = "0.2.25")
`;
const repaired = codeBlock`
  bazel_dep(name = "gazelle", version = "0.55.0")
  bazel_dep(name = "platforms", version = "1.1.0")
  bazel_dep(name = "rules_cc", version = "0.2.26")
`;
const existingLock = 'old lock content\n';
const success = { stdout: '', stderr: '' };
const graph = {
  stdout: JSON.stringify({
    key: '<root>',
    root: true,
    dependencies: [
      { name: 'rules_cc', originalVersion: '0.2.25', version: '0.2.26' },
      { name: 'platforms', originalVersion: '1.0.0', version: '1.1.0' },
    ],
  }),
  stderr: 'WARNING: Direct dependency check failed.',
};

function generationError(stderr: string): ExecError {
  return new ExecError('original lockfile generation failure', {
    cmd: generateCommand,
    stderr,
    stdout: '',
    options: {},
    exitCode: 37,
  });
}

const mismatch = generationError(
  'INFO: Resolving modules\r\nERROR: Direct dependency check failed.\r\n',
);

function createRepair() {
  const applyAdditionalUpdates =
    vi.fn<NonNullable<UpdateArtifact['applyAdditionalUpdates']>>();
  return {
    newPackageFileContent: candidate,
    existingLockContent: existingLock,
    updatedDeps: [{ depName: 'gazelle' }],
    applyAdditionalUpdates,
  };
}

const repairedModule = {
  file: { type: 'addition', path: moduleFile, contents: repaired },
  notice: {
    file: moduleFile,
    message: codeBlock`
      Bazel selected these direct dependency versions to satisfy the dependency graph:

      - \`platforms\` from \`1.0.0\` to \`1.1.0\`
      - \`rules_cc\` from \`0.2.25\` to \`0.2.26\`
    `,
  },
} satisfies UpdateArtifactsResult;

function artifactError(stderr: string): UpdateArtifactsResult[] {
  return [{ artifactError: { fileName: lockFile, stderr } }];
}

describe('modules/manager/bazel-module/lockfile', () => {
  beforeEach(() => {
    env.getChildProcessEnv.mockReturnValue(envMock.basic);
    docker.resetPrefetchedImages();
    GlobalConfig.set(adminConfig);
    fs.localPathIsFile.mockResolvedValue(true);
    fs.localPathIsSymbolicLink.mockResolvedValue(false);
  });

  it('returns updated lockfile when modified', async () => {
    fs.readLocalFile.mockResolvedValueOnce('new lock content');
    const execSnapshots = mockExecAll();
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: ['MODULE.bazel.lock'],
      }),
    );

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      undefined,
      undefined,
    );

    expect(result).toEqual([
      {
        file: {
          type: 'addition',
          path: 'MODULE.bazel.lock',
          contents: 'new lock content',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'bazel mod deps --lockfile_mode=update' },
    ]);
    expect(fs.deleteLocalFile).not.toHaveBeenCalled();
  });

  it('returns updated lockfile when in not_added', async () => {
    fs.readLocalFile.mockResolvedValueOnce('new lock content');
    const execSnapshots = mockExecAll();
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: [],
        not_added: ['MODULE.bazel.lock'],
      }),
    );

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      undefined,
      undefined,
    );

    expect(result).toEqual([
      {
        file: {
          type: 'addition',
          path: 'MODULE.bazel.lock',
          contents: 'new lock content',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'bazel mod deps --lockfile_mode=update' },
    ]);
  });

  it('returns null when lockfile is not modified', async () => {
    const execSnapshots = mockExecAll();
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: [],
      }),
    );

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      undefined,
      undefined,
    );

    expect(result).toBeNull();
    expect(execSnapshots).toMatchObject([
      { cmd: 'bazel mod deps --lockfile_mode=update' },
    ]);
  });

  it('deletes lockfile during maintenance', async () => {
    fs.readLocalFile.mockResolvedValueOnce('new lock content');
    const execSnapshots = mockExecAll();
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: ['MODULE.bazel.lock'],
      }),
    );

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      true,
      undefined,
    );

    expect(result).toEqual([
      {
        file: {
          type: 'addition',
          path: 'MODULE.bazel.lock',
          contents: 'new lock content',
        },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'bazel mod deps --lockfile_mode=update' },
    ]);
    expect(fs.deleteLocalFile).toHaveBeenCalledWith('MODULE.bazel.lock');
  });

  it('does not delete lockfile when not in maintenance', async () => {
    mockExecAll();
    git.getRepoStatus.mockResolvedValueOnce(
      partial<StatusResult>({
        modified: [],
      }),
    );

    await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      false,
      undefined,
    );

    expect(fs.deleteLocalFile).not.toHaveBeenCalled();
  });

  it('re-throws TEMPORARY_ERROR', async () => {
    mockExecAll(new Error(TEMPORARY_ERROR));

    await expect(
      updateBazelLockfile(
        'MODULE.bazel.lock',
        'MODULE.bazel',
        undefined,
        undefined,
      ),
    ).rejects.toThrow(TEMPORARY_ERROR);
  });

  it('returns artifactError on exec failure', async () => {
    mockExecAll(new Error('bazel mod deps failed'));

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      undefined,
      undefined,
    );

    expect(result).toEqual([
      {
        artifactError: {
          fileName: 'MODULE.bazel.lock',
          stderr: 'bazel mod deps failed',
        },
      },
    ]);
  });

  it('returns null when bazelModDeps is not allowed', async () => {
    GlobalConfig.set({ ...adminConfig, allowedUnsafeExecutions: [] });
    const execSnapshots = mockExecAll();

    const result = await updateBazelLockfile(
      'MODULE.bazel.lock',
      'MODULE.bazel',
      undefined,
      undefined,
      createRepair(),
    );

    expect(result).toBeNull();
    expect(execSnapshots).toBeEmptyArray();
    expect(logger.logger.once.warn).toHaveBeenCalledWith(
      { command: 'bazel mod deps --lockfile_mode=update' },
      'Bazel command was requested to run, but `bazelModDeps` is not permitted in the allowedUnsafeExecutions',
    );
  });

  describe('direct dependency repair', () => {
    it('runs once on success even when Bazel reports a warning', async () => {
      const repair = createRepair();
      const commands = mockExecAll({ stdout: '', stderr: mismatch.stderr });
      git.getRepoStatus.mockResolvedValueOnce(
        partial<StatusResult>({ modified: [] }),
      );
      fs.readLocalFile.mockResolvedValueOnce(existingLock);

      const result = await updateBazelLockfile(
        lockFile,
        moduleFile,
        undefined,
        undefined,
        repair,
      );

      expect(result).toEqual([]);
      expect(commands).toMatchObject([{ cmd: generateCommand }]);
      expect(repair.applyAdditionalUpdates).not.toHaveBeenCalled();
    });

    it.each`
      lockContent
      ${''}
      ${null}
    `(
      'reports a failed generation when the lockfile is missing or empty',
      async ({ lockContent }) => {
        const commands = mockExecSequence([success]);
        git.getRepoStatus.mockResolvedValueOnce(
          partial<StatusResult>({ modified: [] }),
        );
        fs.readLocalFile.mockResolvedValueOnce(lockContent);

        const result = await updateBazelLockfile(
          lockFile,
          moduleFile,
          undefined,
          undefined,
          createRepair(),
        );

        expect(commands).toMatchObject([{ cmd: generateCommand }]);
        expect(result).toEqual(
          artifactError('Could not read the regenerated MODULE.bazel.lock'),
        );
      },
    );

    it.each`
      isRegular | isSymlink
      ${false}  | ${false}
      ${true}   | ${true}
    `(
      'does not repair a non-regular lockfile or symlink',
      async ({ isRegular, isSymlink }) => {
        fs.localPathIsFile
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(isRegular);
        fs.localPathIsSymbolicLink
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(isSymlink);
        const commands = mockExecSequence([mismatch]);
        const repair = createRepair();

        const result = await updateBazelLockfile(
          lockFile,
          moduleFile,
          undefined,
          undefined,
          repair,
        );

        expect(result).toEqual(artifactError(mismatch.message));
        expect(commands).toMatchObject([{ cmd: generateCommand }]);
        expect(repair.applyAdditionalUpdates).not.toHaveBeenCalled();
        expect(fs.writeLocalFile).not.toHaveBeenCalled();
      },
    );

    it.each`
      afterCommand | expectedLockWrites
      ${1}         | ${[]}
      ${2}         | ${[]}
      ${3}         | ${[[lockFile, existingLock]]}
    `(
      'aborts without following a symlink created by command $afterCommand',
      async ({ afterCommand, expectedLockWrites }) => {
        const commands = mockExecSequence([mismatch, graph, success]);
        const repair = createRepair();
        repair.applyAdditionalUpdates.mockResolvedValueOnce(repaired);
        fs.localPathIsSymbolicLink.mockImplementation((file) =>
          Promise.resolve(file === lockFile && commands.length >= afterCommand),
        );

        await expect(
          updateBazelLockfile(
            lockFile,
            moduleFile,
            undefined,
            undefined,
            repair,
          ),
        ).rejects.toMatchObject({
          message: TEMPORARY_ERROR,
          cause: { message: `Bazel replaced ${lockFile} with a symbolic link` },
        });

        expect(commands).toHaveLength(afterCommand);
        expect(fs.deleteLocalFile).not.toHaveBeenCalled();
        expect(
          fs.writeLocalFile.mock.calls.filter(([file]) => file === lockFile),
        ).toEqual(expectedLockWrites);
        expect(fs.writeLocalFile).toHaveBeenCalledWith(moduleFile, candidate);
        expect(fs.readLocalFile).not.toHaveBeenCalled();
      },
    );

    it.each`
      error                                                          | maintenance  | allowRepair
      ${mismatch}                                                    | ${undefined} | ${false}
      ${mismatch}                                                    | ${true}      | ${true}
      ${generationError('ERROR: Error applying patch')}              | ${undefined} | ${true}
      ${generationError('WARNING: Direct dependency check failed.')} | ${undefined} | ${true}
      ${new Error('ERROR: Direct dependency check failed.')}         | ${undefined} | ${true}
    `(
      'does not probe for $error with maintenance=$maintenance and allowRepair=$allowRepair',
      async ({ error, maintenance, allowRepair }) => {
        const repair = createRepair();
        const commands = mockExecAll(error);

        const result = await updateBazelLockfile(
          lockFile,
          moduleFile,
          maintenance,
          undefined,
          allowRepair ? repair : undefined,
        );

        expect(result).toEqual(artifactError(error.message));
        expect(commands).toMatchObject([{ cmd: generateCommand }]);
        expect(repair.applyAdditionalUpdates).not.toHaveBeenCalled();
        expect(fs.writeLocalFile).not.toHaveBeenCalled();
      },
    );

    it('applies graph versions and returns the verified module, lockfile and sorted notice', async () => {
      const commands = mockExecSequence([mismatch, graph, success]);
      const repair = createRepair();
      repair.applyAdditionalUpdates.mockResolvedValueOnce(repaired);
      fs.readLocalFile
        .mockResolvedValueOnce(repaired)
        .mockResolvedValueOnce('new lock content\n');

      const result = await updateBazelLockfile(
        lockFile,
        moduleFile,
        undefined,
        '1.18.0',
        repair,
      );

      expect(commands).toMatchObject(
        [generateCommand, probeCommand, generateCommand].map((cmd) => ({
          cmd,
          options: { cwd: '/tmp/github/some/repo/nested' },
        })),
      );
      expect(repair.applyAdditionalUpdates).toHaveBeenCalledExactlyOnceWith(
        candidate,
        [
          { depName: 'rules_cc', currentValue: '0.2.25', newValue: '0.2.26' },
          { depName: 'platforms', currentValue: '1.0.0', newValue: '1.1.0' },
        ],
      );
      expect(fs.writeLocalFile).toHaveBeenCalledWith(moduleFile, repaired);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(lockFile, existingLock);
      expect(fs.writeLocalFile.mock.invocationCallOrder[1]).toBeLessThan(
        exec.mock.invocationCallOrder[2],
      );
      expect(fs.readLocalFile).toHaveBeenNthCalledWith(1, moduleFile, 'utf8');
      expect(fs.readLocalFile).toHaveBeenNthCalledWith(2, lockFile, 'utf8');
      expect(result).toEqual([
        repairedModule,
        {
          file: {
            type: 'addition',
            path: lockFile,
            contents: 'new lock content\n',
          },
        },
      ]);
      expect(logger.logger.warn).not.toHaveBeenCalled();
    });

    it('quotes the root argument in Docker and accepts an unchanged lockfile', async () => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
      const image = GlobalConfig.get('dockerSidecarImage');
      const commands = mockExecSequence([
        success, // docker pull
        success, // docker ps
        mismatch,
        success, // docker ps after failure
        success, // docker ps
        graph,
        success, // docker ps
        success,
      ]);
      const repair = createRepair();
      repair.applyAdditionalUpdates.mockResolvedValueOnce(repaired);
      fs.readLocalFile
        .mockResolvedValueOnce(repaired)
        .mockResolvedValueOnce(existingLock);

      const result = await updateBazelLockfile(
        lockFile,
        moduleFile,
        undefined,
        '1.18.0',
        repair,
      );

      expect(
        commands.filter(({ cmd }) => cmd.startsWith('docker run')),
      ).toMatchObject(
        [generateCommand, probeCommand, generateCommand].map((cmd) => ({
          cmd: expect.stringContaining(
            `-w "/tmp/github/some/repo/nested" ${image} bash -l -c 'install-tool bazelisk 1.18.0 && ${cmd}'`,
          ),
          options: { cwd: '/tmp/github/some/repo/nested' },
        })),
      );
      expect(result).toEqual([repairedModule]);
    });

    it.each`
      probe                                   | edited                             | expectedEdits
      ${new Error('probe')}                   | ${repaired}                        | ${0}
      ${{ ...success, stderr: graph.stdout }} | ${repaired}                        | ${0}
      ${graph}                                | ${null}                            | ${1}
      ${graph}                                | ${new Error('second edit failed')} | ${1}
    `(
      'returns the original error when the probe fails or no valid edit completes',
      async ({ probe, edited, expectedEdits }) => {
        const commands = mockExecSequence([mismatch, probe]);
        const repair = createRepair();
        repair.applyAdditionalUpdates.mockImplementationOnce(async () => {
          await fs.writeLocalFile(moduleFile, 'partial edit');
          if (edited instanceof Error) {
            throw edited;
          }
          return edited;
        });

        const result = await updateBazelLockfile(
          lockFile,
          moduleFile,
          undefined,
          undefined,
          repair,
        );

        expect(commands).toMatchObject([
          { cmd: generateCommand },
          { cmd: probeCommand },
        ]);
        expect(repair.applyAdditionalUpdates).toHaveBeenCalledTimes(
          expectedEdits,
        );
        expect(fs.writeLocalFile).toHaveBeenCalledWith(lockFile, existingLock);
        expect(fs.writeLocalFile).toHaveBeenLastCalledWith(
          moduleFile,
          candidate,
        );
        expect(result).toEqual(artifactError(mismatch.message));
      },
    );

    it('aborts the repository update if either file cannot be restored', async () => {
      mockExecSequence([mismatch, new Error('probe failed')]);
      const repair = createRepair();
      const writeError = new Error('could not restore lockfile');
      fs.writeLocalFile.mockRejectedValueOnce(writeError);

      await expect(
        updateBazelLockfile(lockFile, moduleFile, undefined, undefined, repair),
      ).rejects.toMatchObject({ message: TEMPORARY_ERROR, cause: writeError });

      expect(fs.writeLocalFile).toHaveBeenCalledWith(lockFile, existingLock);
      expect(fs.writeLocalFile).toHaveBeenCalledWith(moduleFile, candidate);
    });

    it.each`
      error
      ${new Error(TEMPORARY_ERROR)}
      ${new Error(REPOSITORY_CHANGED)}
      ${new Error(PLATFORM_RATE_LIMIT_EXCEEDED)}
      ${new Error(CONFIG_VALIDATION)}
      ${new ExternalHostError(new Error('registry unavailable'))}
    `(
      'restores both files and propagates $error from the repair',
      async ({ error }) => {
        mockExecSequence([mismatch, graph]);
        const repair = createRepair();
        repair.applyAdditionalUpdates.mockImplementationOnce(async () => {
          await fs.writeLocalFile(moduleFile, 'partial edit');
          throw error;
        });

        await expect(
          updateBazelLockfile(
            lockFile,
            moduleFile,
            undefined,
            undefined,
            repair,
          ),
        ).rejects.toBe(error);

        expect(fs.writeLocalFile).toHaveBeenCalledWith(lockFile, existingLock);
        expect(fs.writeLocalFile).toHaveBeenLastCalledWith(
          moduleFile,
          candidate,
        );
      },
    );

    it.each`
      retry                                                        | finalModule  | finalLock                   | errorMessage
      ${generationError('ERROR: Direct dependency check failed.')} | ${repaired}  | ${existingLock}             | ${mismatch.message}
      ${new Error('retry failed')}                                 | ${repaired}  | ${existingLock}             | ${'retry failed'}
      ${success}                                                   | ${'changed'} | ${existingLock}             | ${'MODULE.bazel changed during Bazel lockfile generation'}
      ${success}                                                   | ${repaired}  | ${null}                     | ${'Could not read the regenerated MODULE.bazel.lock'}
      ${success}                                                   | ${repaired}  | ${''}                       | ${'Could not read the regenerated MODULE.bazel.lock'}
      ${success}                                                   | ${repaired}  | ${new Error('read failed')} | ${'read failed'}
    `(
      'restores both files when the retry cannot produce artifacts',
      async ({ retry, finalModule, finalLock, errorMessage }) => {
        const commands = mockExecSequence([mismatch, graph, retry]);
        const repair = createRepair();
        repair.applyAdditionalUpdates.mockResolvedValueOnce(repaired);
        fs.readLocalFile.mockResolvedValueOnce(finalModule);
        if (finalLock instanceof Error) {
          fs.readLocalFile.mockRejectedValueOnce(finalLock);
        } else {
          fs.readLocalFile.mockResolvedValueOnce(finalLock);
        }

        const result = await updateBazelLockfile(
          lockFile,
          moduleFile,
          undefined,
          undefined,
          repair,
        );

        expect(commands).toMatchObject([
          { cmd: generateCommand },
          { cmd: probeCommand },
          { cmd: generateCommand },
        ]);
        expect(fs.writeLocalFile).toHaveBeenNthCalledWith(
          3,
          lockFile,
          existingLock,
        );
        expect(fs.writeLocalFile).toHaveBeenLastCalledWith(
          moduleFile,
          candidate,
        );
        expect(result).toEqual(artifactError(errorMessage));
      },
    );
  });
});
