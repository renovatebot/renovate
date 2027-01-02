import { setTimeout } from 'node:timers/promises';
import { ERROR, WARN } from 'bunyan';
import fs from 'fs-extra';
import type { RenovateConfig } from '~test/util.ts';
import { logger, partial } from '~test/util.ts';
import { GlobalConfig } from '../../config/global.ts';
import type { AllConfig } from '../../config/types.ts';
import { DockerDatasource } from '../../modules/datasource/docker/index.ts';
import * as platform from '../../modules/platform/index.ts';
import * as hostRules from '../../util/host-rules.ts';
import * as secrets from '../../util/sanitize.ts';
import * as repositoryWorker from '../repository/index.ts';
import type { ProcessResult } from '../repository/result.ts';
import * as configParser from './config/parse/index.ts';
import * as globalWorker from './index.ts';
import * as limits from './limits.ts';

vi.mock('node:timers/promises');
vi.mock('../repository/index.ts');
vi.mock('../../util/fs/index.ts');

vi.mock('fs-extra', async () => {
  const realFs = await vi.importActual<typeof fs>('fs-extra');
  return {
    default: {
      ensureDir: vi.fn(),
      remove: vi.fn(),
      readFile: vi.fn((file: string, options: any) => {
        if (file.endsWith('.wasm.gz')) {
          return realFs.readFile(file, options);
        }
        return undefined;
      }),
      writeFile: vi.fn(),
      outputFile: vi.fn(),
    },
  };
});

// TODO: why do we need git here?
vi.unmock('../../util/git/index.ts');

const addSecretForSanitizing = vi.spyOn(secrets, 'addSecretForSanitizing');
const parseConfigs = vi.spyOn(configParser, 'parseConfigs');
const initPlatform = vi.spyOn(platform, 'initPlatform');

describe('workers/global/index', () => {
  beforeEach(() => {
    logger.getProblems.mockImplementation(() => []);
    logger.logLevel.mockImplementation(() => 'info');
    initPlatform.mockImplementation((input) => Promise.resolve(input));
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', undefined);
    vi.stubEnv('AWS_SESSION_TOKEN', undefined);
    vi.stubEnv('COREPACK_NPM_TOKEN', undefined);
    vi.stubEnv('COREPACK_NPM_PASSWORD', undefined);
  });

  describe('getRepositoryConfig', () => {
    const globalConfig: RenovateConfig = { baseDir: '/tmp/base' };

    GlobalConfig.set({ platform: 'gitlab' });

    it('should generate correct topLevelOrg/parentOrg with multiple levels', async () => {
      const repository = 'a/b/c/d';
      const repoConfig = await globalWorker.getRepositoryConfig(
        globalConfig,
        repository,
      );
      expect(repoConfig.topLevelOrg).toBe('a');
      expect(repoConfig.parentOrg).toBe('a/b/c');
      expect(repoConfig.repository).toBe('a/b/c/d');
    });

    it('should generate correct topLevelOrg/parentOrg with two levels', async () => {
      const repository = 'a/b';
      const repoConfig = await globalWorker.getRepositoryConfig(
        globalConfig,
        repository,
      );
      expect(repoConfig.topLevelOrg).toBe('a');
      expect(repoConfig.parentOrg).toBe('a');
      expect(repoConfig.repository).toBe('a/b');
    });

    it('stores repositoryEntryConfig for repositories[] object entries', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(globalConfig, {
        repository: 'test/repo',
        extends: [':automergeAll'],
        packageRules: [{ matchPackageNames: ['lodash'], enabled: false }],
      });
      expect(repoConfig.repositoryEntryConfig).toEqual({
        extends: [':automergeAll'],
        packageRules: [{ matchPackageNames: ['lodash'], enabled: false }],
      });
      expect(repoConfig.repository).toBe('test/repo');
    });

    it('extracts admin-level options from object entry to top level', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(
        { ...globalConfig, onboarding: true },
        {
          repository: 'test/repo',
          onboarding: false,
          requireConfig: 'optional',
          allowedCommands: ['^hack/vendor$'],
          dryRun: 'full',
          extends: [':automergeAll'],
          packageRules: [{ matchPackageNames: ['lodash'], enabled: false }],
        },
      );
      // Admin options promoted to top level and override global config
      expect(repoConfig.onboarding).toBe(false);
      expect(repoConfig.requireConfig).toBe('optional');
      expect(repoConfig.allowedCommands).toEqual(['^hack/vendor$']);
      expect(repoConfig.dryRun).toBe('full');
      // Repo-level options remain in repositoryEntryConfig
      expect(repoConfig.repositoryEntryConfig).toEqual({
        extends: [':automergeAll'],
        packageRules: [{ matchPackageNames: ['lodash'], enabled: false }],
      });
    });

    it('ignores urlReplacements in a repositories[] entry', async () => {
      const urlReplacements = [
        {
          matchUrlPrefix: 'https://repo.example.com/',
          replaceUrlPrefix: 'https://mirror.example.com/',
        },
      ];
      const config: AllConfig = { ...globalConfig, urlReplacements };
      const repoConfig = await globalWorker.getRepositoryConfig(config, {
        repository: 'test/repo',
        urlReplacements: [
          {
            matchUrlPrefix: 'https://repo.example.com/',
            replaceUrlPrefix: 'https://other.example.com/',
          },
        ],
      });

      expect(repoConfig.urlReplacements).toEqual(urlReplacements);
      expect(repoConfig.repositoryEntryConfig).toBeUndefined();
      expect(logger.logger.warn).toHaveBeenCalledWith(
        { repository: 'test/repo', option: 'urlReplacements' },
        'Ignoring a global option which a repositories[] entry cannot override',
      );
    });

    it('does not set repositoryEntryConfig when only admin-level options are present', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(globalConfig, {
        repository: 'test/repo',
        onboarding: false,
      });
      expect(repoConfig.onboarding).toBe(false);
      expect(repoConfig.repositoryEntryConfig).toBeUndefined();
    });

    it('GlobalConfig.set picks up per-repo onboarding override', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(
        { ...globalConfig, onboarding: true },
        {
          repository: 'test/repo',
          onboarding: false,
        },
      );
      GlobalConfig.set(repoConfig);
      expect(GlobalConfig.get('onboarding')).toBe(false);
    });

    it('GlobalConfig.set replaces global toolSettings with per-repo toolSettings', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(
        { ...globalConfig, toolSettings: { jvmMaxMemory: 2048 } },
        {
          repository: 'test/repo',
          toolSettings: { nodeMaxMemory: 4096 },
        },
      );
      GlobalConfig.set(repoConfig);
      expect(GlobalConfig.get('toolSettings')).toStrictEqual({
        nodeMaxMemory: 4096,
      });
    });

    it('does not store repositoryEntryConfig for repositories[] string entries', async () => {
      const repoConfig = await globalWorker.getRepositoryConfig(
        globalConfig,
        'test/repo',
      );
      expect(repoConfig.repositoryEntryConfig).toBeUndefined();
      expect(repoConfig.repository).toBe('test/repo');
    });
  });

  it('handles config warnings and errors', async () => {
    parseConfigs.mockResolvedValueOnce({
      repositories: [],
      // @ts-expect-error -- testing
      maintainYarnLock: true,
      foo: 1,
    });
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'key');
    vi.stubEnv('AWS_SESSION_TOKEN', 'token');
    vi.stubEnv('COREPACK_NPM_TOKEN', 'corepack-token');
    vi.stubEnv('COREPACK_NPM_PASSWORD', 'corepack-password');
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(addSecretForSanitizing).toHaveBeenCalledTimes(4);
  });

  it('handles zero repos', async () => {
    parseConfigs.mockResolvedValueOnce({
      baseDir: '/tmp/base',
      cacheDir: '/tmp/cache',
      repositories: [],
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(parseConfigs).toHaveBeenCalledTimes(1);
    expect(repositoryWorker.renovateRepository).not.toHaveBeenCalled();
  });

  it('handles local', async () => {
    parseConfigs.mockResolvedValueOnce({
      platform: 'local',
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(parseConfigs).toHaveBeenCalledTimes(1);
    expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(1);
  });

  it('processes repositories', async () => {
    parseConfigs.mockResolvedValueOnce({
      gitAuthor: 'a@b.com',
      enabled: true,
      repositories: ['a', 'b'],
      hostRules: [
        {
          hostType: DockerDatasource.id,
          username: 'some-user',
          password: 'some-password',
        },
      ],
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(parseConfigs).toHaveBeenCalledTimes(1);
    expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(2);
  });

  it('waits repositoryDelaySeconds between repositories but not before the first', async () => {
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      repositories: ['a', 'b', 'c'],
      repositoryDelaySeconds: 5,
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(3);
    expect(setTimeout).toHaveBeenCalledTimes(2);
    expect(setTimeout).toHaveBeenCalledWith(5000);
  });

  it('does not wait between repositories by default', async () => {
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      repositories: ['a', 'b'],
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(setTimeout).not.toHaveBeenCalled();
  });

  it('returns the exit code of the first errored repository when exitCodeForErrors is enabled', async () => {
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      exitCodeForErrors: true,
      repositories: ['a', 'b', 'c'],
    });
    vi.mocked(repositoryWorker.renovateRepository)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(partial<ProcessResult>({ exitCode: 5 }))
      .mockResolvedValueOnce(partial<ProcessResult>({ exitCode: 6 }));

    await expect(globalWorker.start()).resolves.toBe(5);
    expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(3);
  });

  it('ignores repository exit codes when exitCodeForErrors is disabled', async () => {
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      repositories: ['a'],
    });
    vi.mocked(repositoryWorker.renovateRepository).mockResolvedValueOnce(
      partial<ProcessResult>({ exitCode: 5 }),
    );

    await expect(globalWorker.start()).resolves.toBe(0);
  });

  it('exposes endpoint and internalHostAccess to the platform initialization', async () => {
    // so a self-hosted Platform doesn't lead to an explicit allowlist when using `internalHostAccess=block`, or seeing a warning when using `internalHostAccess=warn`
    let globalConfigDuringInit: Record<string, unknown> | undefined;
    initPlatform.mockImplementation((input) => {
      globalConfigDuringInit = { ...GlobalConfig.get() };
      return Promise.resolve(input);
    });
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      repositories: [],
      platform: 'gitea',
      endpoint: 'https://gitea.internal/',
      internalHostAccess: 'block',
    });

    await expect(globalWorker.start()).resolves.toBe(0);

    expect(globalConfigDuringInit).toMatchObject({
      platform: 'gitea',
      endpoint: 'https://gitea.internal/',
      internalHostAccess: 'block',
    });
    // still set for the preset validation and autodiscovery which follow initialization
    expect(GlobalConfig.get('internalHostAccess')).toBe('block');
  });

  it("does not filter the self-hosted admin's own hostRules headers against allowedHeaders", async () => {
    // `allowedHeaders` constrains what a repository or preset may set, not the self-hosted administrator
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      repositories: ['a'],
      allowedHeaders: ['X-*'],
      hostRules: [
        {
          matchHost: 'registry.example.com',
          headers: { 'X-Allowed': 'yes', Authorization: 'from-admin' },
        },
      ],
    });

    await expect(globalWorker.start()).resolves.toBe(0);

    expect(hostRules.find({ url: 'https://registry.example.com' })).toEqual({
      headers: { 'X-Allowed': 'yes', Authorization: 'from-admin' },
      internalHostGrant: { implicit: true },
      trustedHeaderNames: ['X-Allowed', 'Authorization'],
    });
    const denialWarnings = logger.logger.warn.mock.calls.filter(
      ([, message]) =>
        message ===
        "Ignoring hostRules headers not permitted by this Renovate instance's `allowedHeaders`",
    );
    expect(denialWarnings).toHaveLength(0);
  });

  it("carries the admin's own hostRules headers over to every repository, regardless of a repositories[] entry's own allowedHeaders", async () => {
    // `GlobalConfig` still reflects the previous repository (or the global config) when the admin's hostRules are re-registered per repo - this must not matter, as the admin's own headers are exempt from `allowedHeaders` altogether
    const headersSeenPerRepo: (string | undefined)[] = [];
    vi.mocked(repositoryWorker.renovateRepository).mockImplementation(() => {
      headersSeenPerRepo.push(
        hostRules.find({ url: 'https://registry.example.com' }).headers
          ?.Authorization,
      );
      return Promise.resolve(undefined);
    });
    parseConfigs.mockResolvedValueOnce({
      enabled: true,
      allowedHeaders: ['X-*'],
      repositories: [
        { repository: 'a', allowedHeaders: ['Authorization'] },
        'b',
      ],
      hostRules: [
        {
          matchHost: 'registry.example.com',
          headers: { Authorization: 'from-admin' },
        },
      ],
    });

    await expect(globalWorker.start()).resolves.toBe(0);

    expect(headersSeenPerRepo).toEqual(['from-admin', 'from-admin']);
  });

  it('processes repositories break', async () => {
    const isLimitReached = vi.spyOn(limits, 'isLimitReached');
    isLimitReached.mockReturnValue(true);
    parseConfigs.mockResolvedValueOnce({
      gitAuthor: 'a@b.com',
      enabled: true,
      repositories: ['a', 'b'],
      hostRules: [
        {
          hostType: DockerDatasource.id,
          username: 'some-user',
          password: 'some-password',
        },
      ],
    });
    await globalWorker.start();
    expect(parseConfigs).toHaveBeenCalledTimes(1);
    expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(0);
    isLimitReached.mockReset();
  });

  it('exits with non-zero when errors are logged', async () => {
    parseConfigs.mockResolvedValueOnce({
      baseDir: '/tmp/base',
      cacheDir: '/tmp/cache',
      repositories: [],
    });
    logger.getProblems.mockReset();
    logger.getProblems.mockImplementation(() => [
      {
        level: ERROR,
        msg: 'meh',
      },
    ]);
    await expect(globalWorker.start()).resolves.not.toBe(0);
  });

  it('exits with zero when warnings are logged', async () => {
    vi.stubEnv('LOG_LEVEL', undefined);
    parseConfigs.mockResolvedValueOnce({
      baseDir: '/tmp/base',
      cacheDir: '/tmp/cache',
      repositories: [],
    });
    logger.getProblems.mockReset();
    logger.getProblems.mockImplementation(() => [
      {
        level: WARN,
        msg: 'meh',
      },
    ]);
    await expect(globalWorker.start()).resolves.toBe(0);
  });

  it('does not log info message when log level is not info', async () => {
    logger.logLevel.mockImplementation(() => 'debug');
    parseConfigs.mockResolvedValueOnce({
      baseDir: '/tmp/base',
      cacheDir: '/tmp/cache',
      repositories: [],
    });
    await expect(globalWorker.start()).resolves.toBe(0);
    expect(logger.logger.info).not.toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Set LOG_LEVEL=debug'),
    );
  });

  describe('processes platforms', () => {
    it('github', async () => {
      parseConfigs.mockResolvedValueOnce({
        repositories: ['a'],
        platform: 'github',
        endpoint: 'https://github.com/',
      });
      await globalWorker.start();
      expect(parseConfigs).toHaveBeenCalledTimes(1);
      expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(1);
    });

    it('gitlab', async () => {
      parseConfigs.mockResolvedValueOnce({
        repositories: [{ repository: 'a' }],
        platform: 'gitlab',
        endpoint: 'https://my.gitlab.com/',
      });
      await globalWorker.start();
      expect(parseConfigs).toHaveBeenCalledTimes(1);
      expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(1);
    });
  });

  describe('write repositories to file', () => {
    it('successfully write file', async () => {
      parseConfigs.mockResolvedValueOnce({
        repositories: ['myOrg/myRepo'],
        platform: 'github',
        endpoint: 'https://github.com/',
        writeDiscoveredRepos: '/tmp/renovate-output.json',
      });

      await expect(globalWorker.start()).resolves.toBe(0);
      expect(fs.writeFile).toHaveBeenCalledTimes(1);
      expect(fs.writeFile).toHaveBeenCalledExactlyOnceWith(
        '/tmp/renovate-output.json',
        '["myOrg/myRepo"]',
      );
      expect(parseConfigs).toHaveBeenCalledTimes(1);
      expect(repositoryWorker.renovateRepository).toHaveBeenCalledTimes(0);
    });
  });
});
