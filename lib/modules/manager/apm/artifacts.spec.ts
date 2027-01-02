import upath from 'upath';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { envMock, mockExecAll } from '~test/exec-util.ts';
import { env, fs, git, hostRules, partial } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import { TEMPORARY_ERROR } from '../../../constants/error-messages.ts';
import * as docker from '../../../util/exec/docker/index.ts';
import type { StatusResult } from '../../../util/git/types.ts';
import * as _datasource from '../../datasource/index.ts';
import type { UpdateArtifactsConfig } from '../types.ts';
import { updateArtifacts } from './index.ts';

vi.mock('../../../util/exec/env.ts');
vi.mock('../../../util/fs/index.ts');
vi.mock('../../datasource/index.ts', () => mockDeep());

process.env.CONTAINERBASE = 'true';

const datasource = vi.mocked(_datasource);

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/cache'),
  containerbaseDir: upath.join('/tmp/cache/containerbase'),
  dockerSidecarImage: 'ghcr.io/renovatebot/base-image',
  binarySource: 'global',
};

const config: UpdateArtifactsConfig = {};

/** A `getRepoStatus` result with only the fields the manager reads. */
function repoStatus(status: Partial<StatusResult> = {}): StatusResult {
  return partial<StatusResult>({
    modified: [],
    not_added: [],
    deleted: [],
    ...status,
  });
}

describe('modules/manager/apm/artifacts', () => {
  describe('updateArtifacts', () => {
    beforeEach(() => {
      env.getChildProcessEnv.mockReturnValue(envMock.basic);
      GlobalConfig.set(adminConfig);
      docker.resetPrefetchedImages();
      git.getRepoStatus.mockResolvedValue(repoStatus());
    });

    it('returns null if no updated deps and no lock file maintenance', async () => {
      const execSnapshots = mockExecAll();
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [],
          newPackageFileContent: '',
          config,
        }),
      ).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('returns null if no lock file found', async () => {
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: '',
          config,
        }),
      ).resolves.toBeNull();
      expect(execSnapshots).toEqual([]);
    });

    it('returns null if nothing changed after install', async () => {
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Current apm.lock.yaml');
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config,
        }),
      ).resolves.toBeNull();
      expect(execSnapshots).toMatchObject([{ cmd: 'apm install --no-frozen' }]);
    });

    it('returns the updated lockfile', async () => {
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      git.getRepoStatus.mockResolvedValueOnce(
        repoStatus({ modified: ['apm.lock.yaml'] }),
      );
      fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config,
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'apm.lock.yaml',
            contents: 'New apm.lock.yaml',
          },
        },
      ]);
      expect(execSnapshots).toMatchObject([{ cmd: 'apm install --no-frozen' }]);
    });

    it('returns regenerated harness files alongside the lockfile', async () => {
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      // `apm install` on a `targets: [claude, copilot]` manifest rewrites the
      // lockfile and the deployed harness files, and removes a stale one.
      git.getRepoStatus.mockResolvedValueOnce(
        repoStatus({
          modified: [
            'apm.yml',
            'apm.lock.yaml',
            '.github/copilot-instructions.md',
          ],
          not_added: ['.claude/commands/review.md'],
          deleted: ['.claude/commands/old.md'],
        }),
      );
      fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('# copilot');
      fs.readLocalFile.mockResolvedValueOnce('# review');
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config,
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'apm.lock.yaml',
            contents: 'New apm.lock.yaml',
          },
        },
        {
          file: {
            type: 'addition',
            path: '.github/copilot-instructions.md',
            contents: '# copilot',
          },
        },
        {
          file: {
            type: 'addition',
            path: '.claude/commands/review.md',
            contents: '# review',
          },
        },
        {
          file: { type: 'deletion', path: '.claude/commands/old.md' },
        },
      ]);
      expect(execSnapshots).toMatchObject([{ cmd: 'apm install --no-frozen' }]);
    });

    it('passes the github.com token to apm install', async () => {
      const execSnapshots = mockExecAll();
      hostRules.add({
        hostType: 'github',
        matchHost: 'https://api.github.com/',
        token: 'x-access-token:github-token',
      });
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');

      await updateArtifacts({
        packageFileName: 'apm.yml',
        updatedDeps: [{ depName: 'owner/repo' }],
        newPackageFileContent: 'new',
        config,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'apm install --no-frozen',
          options: {
            env: expect.objectContaining({ GITHUB_APM_PAT: 'github-token' }),
          },
        },
      ]);
    });

    it('passes the token of a github-tags host rule over the platform one', async () => {
      const execSnapshots = mockExecAll();
      hostRules.add({
        hostType: 'github',
        matchHost: 'https://api.github.com/',
        token: 'platform-token',
      });
      hostRules.add({
        hostType: 'github-tags',
        matchHost: 'api.github.com',
        token: 'lookup-token',
      });
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');

      await updateArtifacts({
        packageFileName: 'apm.yml',
        updatedDeps: [{ depName: 'owner/repo' }],
        newPackageFileContent: 'new',
        config,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'apm install --no-frozen',
          options: {
            env: expect.objectContaining({ GITHUB_APM_PAT: 'lookup-token' }),
          },
        },
      ]);
    });

    it('does not pass tokens for other hosts to apm install', async () => {
      const execSnapshots = mockExecAll();
      hostRules.add({
        hostType: 'gitlab',
        matchHost: 'https://gitlab.com/',
        token: 'gitlab-token',
      });
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');

      await updateArtifacts({
        packageFileName: 'apm.yml',
        updatedDeps: [{ depName: 'owner/repo' }],
        newPackageFileContent: 'new',
        config,
      });

      expect(execSnapshots).toHaveLength(1);
      expect(execSnapshots[0].options?.env).not.toHaveProperty(
        'GITHUB_APM_PAT',
      );
    });

    it('runs apm install --update on lockFileMaintenance, keeping the lock file', async () => {
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      git.getRepoStatus.mockResolvedValueOnce(
        repoStatus({ modified: ['apm.lock.yaml'] }),
      );
      fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [],
          newPackageFileContent: 'new',
          config: { ...config, isLockFileMaintenance: true },
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'apm.lock.yaml',
            contents: 'New apm.lock.yaml',
          },
        },
      ]);
      // Deleting the lockfile discards the `deployments` ledger and the
      // deployed-file integrity hashes, which `apm install` cannot rebuild
      // while the deployed files are already on disk.
      expect(fs.deleteLocalFile).not.toHaveBeenCalled();
      expect(execSnapshots).toMatchObject([{ cmd: 'apm install --update' }]);
    });

    it('supports docker mode with tool constraint', async () => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'docker' });
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      git.getRepoStatus.mockResolvedValueOnce(
        repoStatus({ modified: ['apm.lock.yaml'] }),
      );
      fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
      datasource.getPkgReleases.mockResolvedValueOnce({
        releases: [{ version: '0.1.0' }, { version: '0.2.0' }],
      });
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config: { ...config, constraints: { apm: '0.2.0' } },
        }),
      ).resolves.toEqual([
        {
          file: {
            type: 'addition',
            path: 'apm.lock.yaml',
            contents: 'New apm.lock.yaml',
          },
        },
      ]);
      expect(execSnapshots).toMatchObject([
        { cmd: 'docker pull ghcr.io/renovatebot/base-image' },
        { cmd: 'docker ps --filter name=renovate_sidecar -aq' },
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
            'install-tool apm 0.2.0 ' +
            '&& ' +
            'apm install' +
            "'",
        },
      ]);
    });

    it('falls back to the extracted apm constraint', async () => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
      const execSnapshots = mockExecAll();
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      git.getRepoStatus.mockResolvedValueOnce(
        repoStatus({ modified: ['apm.lock.yaml'] }),
      );
      fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
      datasource.getPkgReleases.mockResolvedValueOnce({
        releases: [{ version: '0.1.0' }, { version: '0.2.0' }],
      });

      await updateArtifacts({
        packageFileName: 'apm.yml',
        updatedDeps: [{ depName: 'owner/repo' }],
        newPackageFileContent: 'new',
        config: { ...config, extractedConstraints: { apm: '0.2.0' } },
      });

      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool apm 0.2.0' },
        { cmd: 'apm install' },
      ]);
    });

    it.each`
      constraint    | cmd
      ${'0.39.2'}   | ${'apm install --no-frozen'}
      ${'>=0.30.0'} | ${'apm install --no-frozen'}
      ${'0.36.0'}   | ${'apm install'}
      ${'<0.37.0'}  | ${'apm install'}
    `(
      'runs `$cmd` for apm constraint $constraint',
      async ({ constraint, cmd }: { constraint: string; cmd: string }) => {
        GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
        const execSnapshots = mockExecAll();
        fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
        fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
        git.getRepoStatus.mockResolvedValueOnce(
          repoStatus({ modified: ['apm.lock.yaml'] }),
        );
        fs.readLocalFile.mockResolvedValueOnce('New apm.lock.yaml');
        datasource.getPkgReleases.mockResolvedValueOnce({
          releases: [
            { version: '0.36.0' },
            { version: '0.37.0' },
            { version: '0.39.2' },
          ],
        });

        await updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config: { ...config, constraints: { apm: constraint } },
        });

        expect(execSnapshots).toMatchObject([
          { cmd: expect.stringMatching(/^install-tool apm /) },
          { cmd },
        ]);
      },
    );

    it('rethrows TEMPORARY_ERROR', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      fs.writeLocalFile.mockRejectedValueOnce(new Error(TEMPORARY_ERROR));
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config,
        }),
      ).rejects.toThrow(TEMPORARY_ERROR);
    });

    it('returns artifactError on failure', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('apm.lock.yaml');
      fs.readLocalFile.mockResolvedValueOnce('Old apm.lock.yaml');
      fs.writeLocalFile.mockRejectedValueOnce(new Error('write failed'));
      await expect(
        updateArtifacts({
          packageFileName: 'apm.yml',
          updatedDeps: [{ depName: 'owner/repo' }],
          newPackageFileContent: 'new',
          config,
        }),
      ).resolves.toEqual([
        {
          artifactError: {
            fileName: 'apm.lock.yaml',
            stderr: 'write failed',
          },
        },
      ]);
    });
  });
});
