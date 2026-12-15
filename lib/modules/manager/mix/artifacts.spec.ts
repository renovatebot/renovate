import { codeBlock } from 'common-tags';
import upath from 'upath';
import { mockDeep } from 'vitest-mock-extended';
import type { ExecSnapshots } from '~test/exec-util.ts';
import { envMock, mockExecAll } from '~test/exec-util.ts';
import { hostRules } from '~test/host-rules.ts';
import * as httpMock from '~test/http-mock.ts';
import { env, fs, logger } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import type {
  InternalGlobalConfigOptions,
  RepoGlobalConfig,
} from '../../../config/types.ts';
import type { ConstraintName } from '../../../util/exec/types.ts';
import { getPkgReleases as _getPkgReleases } from '../../datasource/index.ts';
import type { UpdateArtifactsConfig, UpdateArtifactsResult } from '../types.ts';
import { updateArtifacts } from './index.ts';

vi.mock('../../../util/exec/env.ts');
vi.mock('../../../util/fs/index.ts');
vi.mock('../../datasource/index.ts', () => mockDeep());

const getPkgReleases = vi.mocked(_getPkgReleases);

const adminConfig: RepoGlobalConfig & InternalGlobalConfigOptions = {
  // `join` fixes Windows CI
  localDir: upath.join('/tmp/github/some/repo'),
  cacheDir: upath.join('/tmp/cache'),
  containerbaseDir: upath.join('/tmp/cache/containerbase'),
  binarySource: 'global',
};

// support install mode
process.env.CONTAINERBASE = 'true';

const privateCacheDir = upath.join('/tmp/cache/__renovate-private-cache');

const config: UpdateArtifactsConfig = {};
const constraints: Partial<Record<ConstraintName, string>> = {
  erlang: '25.0.0.0',
  elixir: 'v1.13.4',
};

describe('modules/manager/mix/artifacts', () => {
  beforeEach(() => {
    env.getChildProcessEnv.mockReturnValue(envMock.basic);
    GlobalConfig.set(adminConfig);
    fs.privateCacheDir.mockReturnValue(privateCacheDir);
  });

  afterEach(() => {
    GlobalConfig.reset();
  });

  it('returns null if no mix.lock found', async () => {
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if no updatedDeps were provided', async () => {
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [],
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if updatedDeps is empty', async () => {
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if unchanged', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Current mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Current mix.lock');
    const execSnapshots = mockExecAll();
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '',
        config,
      }),
    ).resolves.toBeNull();
    expect(execSnapshots).toMatchObject([
      {
        cmd: 'mix deps.update plug',
        options: { cwd: '/tmp/github/some/repo' },
      },
    ]);
  });

  it('returns null when trying to use lockFileMaintenance with no mix.lock file', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(false);
    fs.findLocalSiblingOrParent.mockResolvedValueOnce(null);

    fs.writeLocalFile.mockClear(); // Clear the mock to ensure we can check if it's called

    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: { ...config, isLockFileMaintenance: true },
      }),
    ).resolves.toBeNull();

    expect(fs.writeLocalFile).not.toHaveBeenCalled();
  });

  it('returns null if no updatedDeps and no lockFileMaintenance', async () => {
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toBeNull();
  });

  it('returns null if using lockFileMaintenance in umbrella project', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('apps/foo/mix.lock');
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
    await expect(
      updateArtifacts({
        packageFileName: 'apps/foo/mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: { ...config, isLockFileMaintenance: true },
      }),
    ).resolves.toBeNull();
    expect(logger.logger.debug).toHaveBeenCalledWith(
      'Cannot use lockFileMaintenance in an umbrella project, see https://docs.renovatebot.com/modules/manager/mix/#lockFileMaintenance',
    );
  });

  it('uses productLinks.documentation in lockFileMaintenance umbrella log URL', async () => {
    GlobalConfig.set({
      ...adminConfig,
      productLinks: { documentation: 'https://custom.example.com/' },
    });
    fs.getSiblingFileName.mockReturnValueOnce('apps/foo/mix.lock');
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
    await expect(
      updateArtifacts({
        packageFileName: 'apps/foo/mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: { ...config, isLockFileMaintenance: true },
      }),
    ).resolves.toBeNull();
    expect(logger.logger.debug).toHaveBeenCalledWith(
      'Cannot use lockFileMaintenance in an umbrella project, see https://custom.example.com/modules/manager/mix/#lockFileMaintenance',
    );
  });

  it('returns updated mix.lock', async () => {
    GlobalConfig.set({
      ...adminConfig,
      binarySource: 'docker',
      dockerSidecarImage: 'ghcr.io/renovatebot/base-image',
    });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    // erlang
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: '24.3.4.1' },
        { version: '25.0.0.0' },
        { version: '27.3.4.3' },
      ],
    });
    // elixir
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: 'v1.8.2' },
        { version: 'v1.13.3' },
        { version: 'v1.13.4' },
      ],
    });

    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        file: { type: 'addition', path: 'mix.lock', contents: 'New mix.lock' },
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
          '-e CI -e HEX_HOME -e CONTAINERBASE_CACHE_DIR ' +
          '-w "/tmp/github/some/repo" ' +
          'ghcr.io/renovatebot/base-image ' +
          "bash -l -c 'install-tool erlang 27.3.4.3 && install-tool elixir v1.13.4 && mix deps.update plug'",
        options: { cwd: '/tmp/github/some/repo' },
      },
    ]);
  });

  it('uses constraints on install mode', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config: {
          ...config,
          constraints: { erlang: '26.0.0', elixir: '1.14.5' },
        },
      }),
    ).resolves.toEqual([
      {
        file: { type: 'addition', path: 'mix.lock', contents: 'New mix.lock' },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 26.0.0' },
      { cmd: 'install-tool elixir 1.14.5' },
      { cmd: 'mix deps.update plug' },
    ]);
  });

  it('falls back to the extracted erlang and elixir constraints', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    // erlang
    getPkgReleases.mockResolvedValueOnce({
      releases: [{ version: '24.3.4.1' }, { version: '26.2.5.4' }],
    });

    await updateArtifacts({
      packageFileName: 'mix.exs',
      updatedDeps: [{ depName: 'plug' }],
      newPackageFileContent: '{}',
      config: {
        ...config,
        extractedConstraints: { erlang: '24.3.4.1', elixir: '1.14.5' },
      },
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 24.3.4.1' },
      { cmd: 'install-tool elixir 1.14.5' },
      { cmd: 'mix deps.update plug' },
    ]);
  });

  describe('erlang constraint from the elixir constraint', () => {
    beforeEach(() => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
      fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
      getPkgReleases.mockImplementation(({ packageName }) => {
        const versions =
          packageName === 'elixir-lang/elixir'
            ? ['v1.10.4', 'v1.13.4', 'v1.15.8', 'v1.18.4', 'v1.20.5']
            : [
                '24.3.4.17',
                '25.3.2.21',
                '26.2.5.4',
                '27.3.4.3',
                '28.3.1.0',
                '29.1.2.0',
              ];
        return Promise.resolve({
          releases: versions.map((version) => ({ version })),
        });
      });
    });

    it.each`
      constraint              | erlang         | elixir
      ${undefined}            | ${'29.1.2.0'}  | ${'v1.20.5'}
      ${'>=1.13.0 <2.0.0-0'}  | ${'29.1.2.0'}  | ${'v1.20.5'}
      ${'>=1.15.0 <1.16.0-0'} | ${'26.2.5.4'}  | ${'v1.15.8'}
      ${'1.18.4'}             | ${'27.3.4.3'}  | ${'1.18.4'}
      ${'1.14.5'}             | ${'25.3.2.21'} | ${'1.14.5'}
      ${'>=1.10.0 <1.11.0-0'} | ${'24.3.4.17'} | ${'v1.10.4'}
      ${'>=1.10.0 <1.10.4.1'} | ${'29.1.2.0'}  | ${'v1.10.4'}
    `(
      'installs erlang $erlang and elixir $elixir for elixir constraint $constraint',
      async ({
        constraint,
        erlang,
        elixir,
      }: {
        constraint: string | undefined;
        erlang: string;
        elixir: string;
      }) => {
        const execSnapshots = mockExecAll();

        await updateArtifacts({
          packageFileName: 'mix.exs',
          updatedDeps: [{ depName: 'plug' }],
          newPackageFileContent: '{}',
          config: { ...config, extractedConstraints: { elixir: constraint } },
        });

        expect(execSnapshots).toMatchObject([
          { cmd: `install-tool erlang ${erlang}` },
          { cmd: `install-tool elixir ${elixir}` },
          { cmd: 'mix deps.update plug' },
        ]);
      },
    );

    it('prefers the configured elixir constraint over the extracted one', async () => {
      const execSnapshots = mockExecAll();

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config: {
          ...config,
          constraints: { elixir: '1.15.8' },
          extractedConstraints: { elixir: '>=1.18.0 <2.0.0-0' },
        },
      });

      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool erlang 26.2.5.4' },
        { cmd: 'install-tool elixir 1.15.8' },
        { cmd: 'mix deps.update plug' },
      ]);
    });

    it('keeps the configured erlang constraint', async () => {
      const execSnapshots = mockExecAll();

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config: {
          ...config,
          constraints: { erlang: '25' },
          extractedConstraints: { elixir: '>=1.18.0 <2.0.0-0' },
        },
      });

      expect(execSnapshots).toMatchObject([
        { cmd: 'install-tool erlang 25.3.2.21' },
        { cmd: 'install-tool elixir v1.20.5' },
        { cmd: 'mix deps.update plug' },
      ]);
    });
  });

  it('authenticates to private repositories in updated dependencies', async () => {
    GlobalConfig.set({
      ...adminConfig,
      binarySource: 'docker',
      dockerSidecarImage: 'ghcr.io/renovatebot/base-image',
    });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
    hostRules.add({
      matchHost: 'https://hex.pm/api/repos/renovate_test/',
      token: 'valid_test_token',
    });

    // erlang
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: '24.3.4.1' },
        { version: '25.0.0.0' },
        { version: '27.3.4.3' },
      ],
    });
    // elixir
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: 'v1.8.2' },
        { version: 'v1.13.3' },
        { version: 'v1.13.4' },
      ],
    });

    const result = await updateArtifacts({
      packageFileName: 'mix.exs',
      updatedDeps: [
        {
          depName: 'private_package',
          packageName: 'private_package:renovate_test',
        },
        {
          depName: 'other_package',
          packageName: 'other_package:unauthorized_organization',
        },
      ],
      newPackageFileContent: '{}',
      config,
    });

    expect(result).toEqual([
      {
        file: { type: 'addition', path: 'mix.lock', contents: 'New mix.lock' },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'docker ps --filter name=renovate_sidecar -aq' },
      {
        cmd:
          'docker run --rm --name=renovate_sidecar --label=renovate_child ' +
          '-v "/tmp/github/some/repo":"/tmp/github/some/repo" ' +
          '-v "/tmp/cache":"/tmp/cache" ' +
          '-e CI ' +
          '-e HEX_HOME ' +
          '-e GIT_CONFIG_KEY_0 ' +
          '-e GIT_CONFIG_VALUE_0 ' +
          '-e GIT_CONFIG_KEY_1 ' +
          '-e GIT_CONFIG_VALUE_1 ' +
          '-e GIT_CONFIG_KEY_2 ' +
          '-e GIT_CONFIG_VALUE_2 ' +
          '-e GIT_CONFIG_COUNT ' +
          '-e CONTAINERBASE_CACHE_DIR ' +
          '-w "/tmp/github/some/repo" ' +
          'ghcr.io/renovatebot/base-image ' +
          "bash -l -c 'install-tool erlang 27.3.4.3 && install-tool elixir v1.13.4 && " +
          'mix hex.organization auth renovate_test --key valid_test_token && ' +
          "mix deps.update private_package other_package'",
        options: { cwd: '/tmp/github/some/repo' },
      },
    ]);
  });

  describe('private registries via registryAliases', () => {
    const publicKey =
      '-----BEGIN RSA PUBLIC KEY-----\nabc\n-----END RSA PUBLIC KEY-----';
    const hexHome = upath.join(privateCacheDir, 'hex');
    const keyFile = upath.join(hexHome, 'repo-0.pem');
    const mixExs = codeBlock`
      defp deps do
        [{:oban_pro, "~> 1.7", repo: "oban"}]
      end
    `;
    const installTools = [
      'install-tool erlang 25.0.0.0',
      'install-tool elixir v1.13.4',
    ];

    let execSnapshots: ExecSnapshots;

    beforeEach(() => {
      GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
      // erlang
      getPkgReleases.mockResolvedValueOnce({
        releases: [{ version: '25.0.0.0' }],
      });
      // elixir
      getPkgReleases.mockResolvedValueOnce({
        releases: [{ version: 'v1.13.4' }],
      });
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
      fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
      execSnapshots = mockExecAll();
    });

    function updateObanPro(
      registryAliases: Record<string, string>,
    ): Promise<UpdateArtifactsResult[] | null> {
      return updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'oban_pro' }],
        newPackageFileContent: mixExs,
        config: { ...config, registryAliases },
      });
    }

    it('adds the repo with its public key and auth key', async () => {
      hostRules.add({
        matchHost: 'https://repo.oban.pro',
        token: 'oban_license_key',
        authType: 'Token-Only',
      });
      httpMock
        .scope('https://repo.oban.pro')
        .get('/public_key')
        .reply(200, publicKey);

      const result = await updateObanPro({ oban: 'https://repo.oban.pro' });

      expect(result).toEqual([
        {
          file: {
            type: 'addition',
            path: 'mix.lock',
            contents: 'New mix.lock',
          },
        },
      ]);
      expect(fs.outputCacheFile).toHaveBeenCalledWith(keyFile, publicKey);
      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        `mix hex.repo add oban https://repo.oban.pro --public-key ${keyFile} --auth-key oban_license_key`,
        'mix deps.update oban_pro',
      ]);
    });

    it('adds an unauthenticated repo without an auth key', async () => {
      httpMock
        .scope('https://repo.oban.pro')
        .get('/public_key')
        .reply(200, publicKey);

      await updateObanPro({ oban: 'https://repo.oban.pro' });

      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        `mix hex.repo add oban https://repo.oban.pro --public-key ${keyFile}`,
        'mix deps.update oban_pro',
      ]);
      expect(execSnapshots.at(-1)?.options?.env).toMatchObject({
        HEX_HOME: hexHome,
      });
    });

    it('ignores registryAliases that mix.exs does not declare', async () => {
      // inherited from top-level config, meant for another manager
      await updateObanPro({ 'jfrog.com': 'some.jfrog.mirror' });

      expect(fs.outputCacheFile).not.toHaveBeenCalled();
      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        'mix deps.update oban_pro',
      ]);
    });

    it('ignores a commented-out repo option', async () => {
      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: codeBlock`
          defp deps do
            # [{:oban_pro, "~> 1.7", repo: "oban"}]
            [{:plug, "~> 1.0"}]
          end
        `,
        config: {
          ...config,
          registryAliases: { oban: 'https://repo.oban.pro' },
        },
      });

      expect(fs.outputCacheFile).not.toHaveBeenCalled();
      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        'mix deps.update plug',
      ]);
    });

    it('ignores an alias for hex.pm itself', async () => {
      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'secret' }],
        newPackageFileContent: codeBlock`
          defp deps do
            [{:secret, "~> 1.0", repo: "hexpm:acme"}, {:plug, "~> 1.0", repo: "hexpm"}]
          end
        `,
        config: {
          ...config,
          registryAliases: {
            hexpm: 'https://repo.hex.pm',
            'hexpm:acme': 'https://repo.hex.pm',
          },
        },
      });

      expect(fs.outputCacheFile).not.toHaveBeenCalled();
      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        'mix deps.update secret',
      ]);
    });

    it('writes the public key inside HEX_HOME when the repo name is a path', async () => {
      httpMock
        .scope('https://repo.oban.pro')
        .get('/public_key')
        .reply(200, publicKey);

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'oban_pro' }],
        newPackageFileContent: codeBlock`
          defp deps do
            [{:oban_pro, "~> 1.7", repo: "../../x"}]
          end
        `,
        config: {
          ...config,
          registryAliases: { '../../x': 'https://repo.oban.pro' },
        },
      });

      expect(fs.outputCacheFile).toHaveBeenCalledExactlyOnceWith(
        keyFile,
        publicKey,
      );
      expect(execSnapshots.map((s) => s.cmd)).toEqual([
        ...installTools,
        `mix hex.repo add ../../x https://repo.oban.pro --public-key ${keyFile}`,
        'mix deps.update oban_pro',
      ]);
    });

    it('returns an artifact error without running mix when the public key cannot be fetched', async () => {
      httpMock.scope('https://repo.oban.pro').get('/public_key').reply(404);

      const result = await updateObanPro({ oban: 'https://repo.oban.pro' });

      expect(result).toEqual([
        {
          artifactError: {
            fileName: 'mix.lock',
            stderr:
              'Unable to fetch the registry public key of hex repo oban from https://repo.oban.pro/public_key',
          },
        },
      ]);
      expect(fs.outputCacheFile).not.toHaveBeenCalled();
      expect(execSnapshots).toEqual([]);
    });

    it('returns an artifact error without running mix when the registry serves an empty public key', async () => {
      httpMock
        .scope('https://repo.oban.pro')
        .get('/public_key')
        .reply(200, '   ');

      const result = await updateObanPro({ oban: 'https://repo.oban.pro' });

      expect(result).toEqual([
        {
          artifactError: {
            fileName: 'mix.lock',
            stderr:
              'Unable to fetch the registry public key of hex repo oban from https://repo.oban.pro/public_key',
          },
        },
      ]);
      expect(fs.outputCacheFile).not.toHaveBeenCalled();
      expect(execSnapshots).toEqual([]);
    });
  });

  it('authenticates to private repositories configured in hostRules', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
    hostRules.add({
      matchHost: 'https://hex.pm/api/repos/an_organization/',
      token: 'an_organization_token',
    });
    // unauthorized_organization token missing
    hostRules.add({
      matchHost: 'https://hex.pm/api/repos/unauthorized_organization/',
    });
    hostRules.add({
      matchHost: 'https://hex.pm/api/repos/other_organization/',
      token: 'other_org_token',
    });
    hostRules.add({
      matchHost: 'https://hex.pm/api/repos/does_not_match_org/packages/',
      token: 'does_not_match_org_token',
    });
    hostRules.add({
      matchHost: 'https://example.com/api/repos/also_does_not_match_org/',
    });
    hostRules.add({ matchHost: 'hex.pm' });

    // erlang
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: '24.3.4.1' },
        { version: '25.0.0.0' },
        { version: '27.3.4.3' },
      ],
    });
    // elixir
    getPkgReleases.mockResolvedValueOnce({
      releases: [
        { version: 'v1.8.2' },
        { version: 'v1.13.3' },
        { version: 'v1.13.4' },
      ],
    });

    const result = await updateArtifacts({
      packageFileName: 'mix.exs',
      updatedDeps: [{ depName: 'some_package' }],
      newPackageFileContent: '{}',
      config,
    });

    expect(result).toEqual([
      {
        file: { type: 'addition', path: 'mix.lock', contents: 'New mix.lock' },
      },
    ]);
    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 27.3.4.3' },
      { cmd: 'install-tool elixir v1.13.4' },
      {
        cmd: 'mix hex.organization auth an_organization --key an_organization_token',
      },
      {
        cmd: 'mix hex.organization auth other_organization --key other_org_token',
      },
      { cmd: 'mix deps.update some_package' },
    ]);
  });

  it('quotes an organization value containing shell metacharacters', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    const execSnapshots = mockExecAll();
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
    // a broad host rule matching all of hex.pm, as opposed to one scoped to
    // a specific organization's repo URL
    hostRules.add({ matchHost: 'hex.pm', token: 'secret_token' });

    // erlang
    getPkgReleases.mockResolvedValueOnce({
      releases: [{ version: '27.3.4.3' }],
    });
    // elixir
    getPkgReleases.mockResolvedValueOnce({
      releases: [{ version: 'v1.13.4' }],
    });

    await updateArtifacts({
      packageFileName: 'mix.exs',
      updatedDeps: [
        {
          depName: 'private_package',
          // organization value as it would be parsed from an attacker-controlled
          // `organization: "..."` field in mix.exs
          packageName: 'private_package:evil --key leaked_or_arbitrary',
        },
      ],
      newPackageFileContent: '{}',
      config,
    });

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 27.3.4.3' },
      { cmd: 'install-tool elixir v1.13.4' },
      {
        cmd: "mix hex.organization auth 'evil --key leaked_or_arbitrary' --key secret_token",
      },
      { cmd: 'mix deps.update private_package' },
    ]);
  });

  describe('git dependencies', () => {
    it('passes git credentials from hostRules to mix', async () => {
      fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
      hostRules.add({
        hostType: 'git-tags',
        matchHost: 'git.example.com',
        token: 'git-tags-token',
      });
      hostRules.add({
        hostType: 'github-tags',
        matchHost: 'github.example.com',
        token: 'github-tags-token',
      });

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'private_git_dep' }],
        newPackageFileContent: '{}',
        config,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'mix deps.update private_git_dep',
          options: {
            env: {
              GIT_CONFIG_COUNT: '6',
              GIT_CONFIG_KEY_0:
                'url.https://ssh:git-tags-token@git.example.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://git:git-tags-token@git.example.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://git-tags-token@git.example.com/.insteadOf',
              GIT_CONFIG_KEY_3:
                'url.https://x-access-token:github-tags-token@github.example.com/.insteadOf',
              GIT_CONFIG_KEY_4:
                'url.https://x-access-token:github-tags-token@github.example.com/.insteadOf',
              GIT_CONFIG_KEY_5:
                'url.https://x-access-token:github-tags-token@github.example.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@git.example.com/',
              GIT_CONFIG_VALUE_1: 'git@git.example.com:',
              GIT_CONFIG_VALUE_2: 'https://git.example.com/',
              GIT_CONFIG_VALUE_3: 'ssh://git@github.example.com/',
              GIT_CONFIG_VALUE_4: 'git@github.example.com:',
              GIT_CONFIG_VALUE_5: 'https://github.example.com/',
            },
          },
        },
      ]);
    });

    it('passes the github.com platform token to mix', async () => {
      fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
      hostRules.add({
        hostType: 'github',
        matchHost: 'api.github.com',
        token: 'github-token',
      });

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'private_git_dep' }],
        newPackageFileContent: '{}',
        config,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'mix deps.update private_git_dep',
          options: {
            env: {
              GIT_CONFIG_COUNT: '3',
              GIT_CONFIG_KEY_0:
                'url.https://x-access-token:github-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://x-access-token:github-token@github.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://x-access-token:github-token@github.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@github.com/',
              GIT_CONFIG_VALUE_1: 'git@github.com:',
              GIT_CONFIG_VALUE_2: 'https://github.com/',
            },
          },
        },
      ]);
    });

    it('passes platform credentials but not hex credentials to mix', async () => {
      fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      const execSnapshots = mockExecAll();
      fs.readLocalFile.mockResolvedValueOnce('New mix.lock');
      hostRules.add({
        hostType: 'gitlab',
        matchHost: 'gitlab.com',
        token: 'gitlab-token',
      });
      hostRules.add({
        hostType: 'hex',
        matchHost: 'repo.example.com',
        token: 'hex-token',
      });

      await updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'private_git_dep' }],
        newPackageFileContent: '{}',
        config,
      });

      expect(execSnapshots).toMatchObject([
        {
          cmd: 'mix deps.update private_git_dep',
          options: {
            env: {
              GIT_CONFIG_COUNT: '3',
              GIT_CONFIG_KEY_0:
                'url.https://gitlab-ci-token:gitlab-token@gitlab.com/.insteadOf',
              GIT_CONFIG_KEY_1:
                'url.https://gitlab-ci-token:gitlab-token@gitlab.com/.insteadOf',
              GIT_CONFIG_KEY_2:
                'url.https://gitlab-ci-token:gitlab-token@gitlab.com/.insteadOf',
              GIT_CONFIG_VALUE_0: 'ssh://git@gitlab.com/',
              GIT_CONFIG_VALUE_1: 'git@gitlab.com:',
              GIT_CONFIG_VALUE_2: 'https://gitlab.com/',
            },
          },
        },
      ]);
    });
  });

  it('returns updated mix.lock in subdir', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.getSiblingFileName.mockReturnValueOnce('subdir/mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    const execSnapshots = mockExecAll();
    await expect(
      updateArtifacts({
        packageFileName: 'subdir/mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config: { ...config, constraints },
      }),
    ).resolves.toEqual([
      {
        file: {
          path: 'subdir/mix.lock',
          type: 'addition',
          contents: 'New mix.lock',
        },
      },
    ]);

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 25.0.0.0' },
      { cmd: 'install-tool elixir v1.13.4' },
      {
        cmd: 'mix deps.update plug',
        options: { cwd: '/tmp/github/some/repo/subdir' },
      },
    ]);
  });

  it('returns updated mix.lock in umbrella project', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.getSiblingFileName.mockReturnValueOnce('apps/foo/mix.lock');
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    const execSnapshots = mockExecAll();
    await expect(
      updateArtifacts({
        packageFileName: 'apps/foo/mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config: { ...config, constraints },
      }),
    ).resolves.toEqual([
      {
        file: {
          path: 'mix.lock',
          type: 'addition',
          contents: 'New mix.lock',
        },
      },
    ]);

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 25.0.0.0' },
      { cmd: 'install-tool elixir v1.13.4' },
      {
        cmd: 'mix deps.update plug',
        options: { cwd: '/tmp/github/some/repo' },
      },
    ]);
  });

  it('supports lockFileMaintenance', async () => {
    GlobalConfig.set({ ...adminConfig, binarySource: 'install' });
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('New mix.lock');

    const execSnapshots = mockExecAll();
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: {
          ...config,
          constraints,
          isLockFileMaintenance: true,
        },
      }),
    ).resolves.toEqual([
      {
        file: {
          path: 'mix.lock',
          type: 'addition',
          contents: 'New mix.lock',
        },
      },
    ]);

    expect(execSnapshots).toMatchObject([
      { cmd: 'install-tool erlang 25.0.0.0' },
      { cmd: 'install-tool elixir v1.13.4' },
      {
        cmd: 'mix deps.get',
        options: { cwd: '/tmp/github/some/repo' },
      },
    ]);
  });

  it('lockFileMaintenance returns null if unchanged', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('Old mix.lock');

    mockExecAll();
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [],
        newPackageFileContent: '{}',
        config: { ...config, isLockFileMaintenance: true },
      }),
    ).resolves.toBeNull();
  });

  it('catches write errors', async () => {
    fs.readLocalFile.mockResolvedValueOnce('Current mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.writeLocalFile.mockImplementationOnce(() => {
      throw new Error('not found');
    });
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      { artifactError: { fileName: 'mix.lock', stderr: 'not found' } },
    ]);
  });

  it('catches exec errors', async () => {
    fs.readLocalFile.mockResolvedValueOnce('Current mix.lock');
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    mockExecAll(new Error('exec-error'));
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      { artifactError: { fileName: 'mix.lock', stderr: 'exec-error' } },
    ]);
  });

  it('detects read errors', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(true);
    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        artifactError: {
          fileName: 'mix.lock',
          stderr: 'Error reading mix.lock',
        },
      },
    ]);
  });

  it('detects read errors (umbrella)', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('apps/foo/mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(false);
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(true);
    await expect(
      updateArtifacts({
        packageFileName: 'apps/foo/mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toEqual([
      {
        artifactError: {
          fileName: 'mix.lock',
          stderr: 'Error reading mix.lock',
        },
      },
    ]);
  });

  it.each`
    isLockFileMaintenance
    ${false}
    ${true}
  `(
    'treats an empty mix.lock as missing (isLockFileMaintenance=$isLockFileMaintenance)',
    async ({ isLockFileMaintenance }) => {
      fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
      fs.readLocalFile.mockResolvedValueOnce('');
      fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
      fs.readLocalFile.mockResolvedValueOnce('');
      const execSnapshots = mockExecAll();

      await expect(
        updateArtifacts({
          packageFileName: 'mix.exs',
          updatedDeps: isLockFileMaintenance ? [] : [{ depName: 'plug' }],
          newPackageFileContent: '{}',
          config: { ...config, isLockFileMaintenance },
        }),
      ).resolves.toBeNull();

      expect(fs.localPathExists).not.toHaveBeenCalled();
      expect(execSnapshots).toHaveLength(0);
    },
  );

  it('treats an empty parent mix.lock as missing', async () => {
    fs.getSiblingFileName.mockReturnValueOnce('apps/foo/mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(false);
    fs.findLocalSiblingOrParent.mockResolvedValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce('');
    const execSnapshots = mockExecAll();

    await expect(
      updateArtifacts({
        packageFileName: 'apps/foo/mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: '{}',
        config,
      }),
    ).resolves.toBeNull();

    expect(fs.localPathExists).toHaveBeenCalledExactlyOnceWith(
      'apps/foo/mix.lock',
    );
    expect(execSnapshots).toHaveLength(0);
  });

  it("handles updates and doesn't try to create mix.lock file if it doesn't exist", async () => {
    fs.getSiblingFileName.mockReturnValueOnce('mix.lock');
    fs.readLocalFile.mockResolvedValueOnce(null);
    fs.localPathExists.mockResolvedValueOnce(false);
    fs.findLocalSiblingOrParent.mockResolvedValueOnce(null);

    const execSnapshots = mockExecAll();

    await expect(
      updateArtifacts({
        packageFileName: 'mix.exs',
        updatedDeps: [{ depName: 'plug' }],
        newPackageFileContent: 'New mix.exs',
        config,
      }),
    ).resolves.toBeNull();

    expect(execSnapshots).toHaveLength(0);
    expect(fs.writeLocalFile).toHaveBeenCalledExactlyOnceWith(
      'mix.exs',
      'New mix.exs',
    );
  });
});
