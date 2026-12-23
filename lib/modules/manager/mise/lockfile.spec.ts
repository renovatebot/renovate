import { codeBlock } from 'common-tags';
import { fs } from '~test/util.ts';
import {
  findLockFile,
  getConfigType,
  getLockFileName,
  getLockedVersion,
  getSidecarDir,
} from './lockfile.ts';
import type { MiseLockFile } from './schema.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/mise/lockfile', () => {
  describe('getConfigType()', () => {
    it.each`
      configPath                | isLocal  | env
      ${'mise.toml'}            | ${false} | ${undefined}
      ${'.mise.toml'}           | ${false} | ${undefined}
      ${'mise.local.toml'}      | ${true}  | ${undefined}
      ${'mise.test.toml'}       | ${false} | ${'test'}
      ${'mise.test.local.toml'} | ${true}  | ${'test'}
      ${'config.toml'}          | ${false} | ${undefined}
    `(
      'returns isLocal=$isLocal env=$env for $configPath',
      ({ configPath, isLocal, env }) => {
        expect(getConfigType(configPath)).toEqual({ isLocal, env });
      },
    );
  });

  describe('getLockFileName()', () => {
    it.each`
      configPath                    | expected
      ${'mise.toml'}                | ${'mise.lock'}
      ${'.mise.toml'}               | ${'mise.lock'}
      ${'config.toml'}              | ${'mise.lock'}
      ${'mise.test.toml'}           | ${'mise.test.lock'}
      ${'mise.staging.toml'}        | ${'mise.staging.lock'}
      ${'mise.local.toml'}          | ${'mise.local.lock'}
      ${'mise.test.local.toml'}     | ${'mise.test.local.lock'}
      ${'subdir/mise.toml'}         | ${'subdir/mise.lock'}
      ${'subdir/mise.prod.toml'}    | ${'subdir/mise.prod.lock'}
      ${'conf.d/python.toml'}       | ${'mise.lock'}
      ${'project/conf.d/node.toml'} | ${'project/mise.lock'}
    `('returns $expected for $configPath', ({ configPath, expected }) => {
      expect(getLockFileName(configPath)).toBe(expected);
    });
  });

  describe('getSidecarDir()', () => {
    it.each`
      lockFileName                           | expected
      ${'mise.lock'}                         | ${'.mise/locks'}
      ${'subdir/mise.lock'}                  | ${'subdir/.mise/locks'}
      ${'.mise/mise.lock'}                   | ${'.mise/locks'}
      ${'.config/mise/mise.lock'}            | ${'.config/mise/locks'}
      ${'.config/mise.lock'}                 | ${'.config/mise/locks'}
      ${'subdir/.config/mise/mise.lock'}     | ${'subdir/.config/mise/locks'}
      ${'mise/mise.lock'}                    | ${'mise/.mise/locks'}
      ${'mise.local.lock'}                   | ${'.mise/locks/mise.local'}
      ${'mise.test.lock'}                    | ${'.mise/locks/mise.test'}
      ${'.config/mise/mise.test.local.lock'} | ${'.config/mise/locks/mise.test.local'}
      ${'.config/mise.local.lock'}           | ${'.config/mise/locks/mise.local'}
      ${'.mise/mise.local.lock'}             | ${'.mise/locks/mise.local'}
    `('returns $expected for $lockFileName', ({ lockFileName, expected }) => {
      expect(getSidecarDir(lockFileName)).toBe(expected);
    });
  });

  describe('findLockFile()', () => {
    const rootConfig = codeBlock`
      monorepo_root = true

      [monorepo]
      config_roots = ["app"]
      lockfile = true
    `;

    async function findLockFileName(configPath: string): Promise<string> {
      return (await findLockFile(configPath)).lockFileName;
    }

    function mockConfigs(configs: Record<string, string>): void {
      fs.localPathExists.mockImplementation((path) =>
        Promise.resolve(path in configs),
      );
      fs.readLocalFile.mockImplementation((path) =>
        Promise.resolve(configs[path]),
      );
    }

    it('returns the lock file beside a config without a monorepo root', async () => {
      mockConfigs({
        'mise.toml': '[tools]\njq = "1.7.1"',
        'app/mise.toml': '',
      });
      await expect(findLockFileName('app/mise.toml')).resolves.toBe(
        'app/mise.lock',
      );
    });

    it.each`
      configPath                          | expected
      ${'mise.toml'}                      | ${'mise.lock'}
      ${'app/mise.toml'}                  | ${'mise.lock'}
      ${'app/.mise.toml'}                 | ${'mise.lock'}
      ${'app/mise.test.toml'}             | ${'mise.test.lock'}
      ${'app/mise.local.toml'}            | ${'mise.local.lock'}
      ${'app/.config/mise.toml'}          | ${'mise.lock'}
      ${'app/.config/mise/config.toml'}   | ${'mise.lock'}
      ${'app/.config/mise/conf.d/a.toml'} | ${'mise.lock'}
      ${'app/.mise/config.toml'}          | ${'mise.lock'}
      ${'app/mise/conf.d/a.toml'}         | ${'mise.lock'}
      ${'app/conf.d/node.toml'}           | ${'mise.lock'}
      ${'libs/core/web/mise.toml'}        | ${'mise.lock'}
    `(
      'returns the root lock file $expected for $configPath',
      async ({ configPath, expected }) => {
        mockConfigs({ 'mise.toml': rootConfig, [configPath]: '' });
        await expect(findLockFileName(configPath)).resolves.toBe(expected);
      },
    );

    it.each`
      rootConfigPath                | configPath                      | expected
      ${'.config/mise.toml'}        | ${'apps/web/.config/mise.toml'} | ${'.config/mise.lock'}
      ${'.config/mise.toml'}        | ${'.config/mise.toml'}          | ${'.config/mise.lock'}
      ${'.config/mise/config.toml'} | ${'app/mise.toml'}              | ${'mise.lock'}
      ${'.config/mise/mise.toml'}   | ${'app/mise.toml'}              | ${'mise.lock'}
      ${'.mise/config.toml'}        | ${'app/mise.toml'}              | ${'mise.lock'}
      ${'mise/config.toml'}         | ${'app/mise.toml'}              | ${'mise.lock'}
    `(
      'returns $expected for $configPath below a root declared in $rootConfigPath',
      async ({ rootConfigPath, configPath, expected }) => {
        mockConfigs({ [rootConfigPath]: rootConfig, [configPath]: '' });
        await expect(findLockFileName(configPath)).resolves.toBe(expected);
      },
    );

    it('returns the root config only when the lock file is not beside the config', async () => {
      mockConfigs({
        '.config/mise.toml': rootConfig,
        'app/mise.toml': '',
      });
      await expect(findLockFile('app/mise.toml')).resolves.toEqual({
        lockFileName: '.config/mise.lock',
        rootConfigPath: '.config/mise.toml',
      });
      await expect(findLockFile('.config/mise.toml')).resolves.toEqual({
        lockFileName: '.config/mise.lock',
      });
    });

    it('keeps the root lock file at the root when mise.toml declares the root', async () => {
      mockConfigs({
        'mise.toml': rootConfig,
        '.config/mise.toml': '[tools]\njq = "1.7.1"',
        'app/mise.toml': '',
      });
      await expect(findLockFileName('app/mise.toml')).resolves.toBe(
        'mise.lock',
      );
      await expect(findLockFileName('.config/mise.toml')).resolves.toBe(
        'mise.lock',
      );
    });

    it('keeps the root lock file at the root when mise.toml and .config/mise.toml both declare the root', async () => {
      mockConfigs({
        'mise.toml': rootConfig,
        '.config/mise.toml': rootConfig,
        'app/mise.toml': '',
      });
      await expect(findLockFile('app/mise.toml')).resolves.toEqual({
        lockFileName: 'mise.lock',
        rootConfigPath: 'mise.toml',
      });
    });

    it('uses the nearest monorepo root, including the config own directory', async () => {
      mockConfigs({
        'mise.toml': rootConfig,
        'nested/mise.toml': rootConfig,
        'nested/mise.test.toml': '',
        'nested/app/mise.toml': '',
      });
      await expect(findLockFileName('nested/app/mise.toml')).resolves.toBe(
        'nested/mise.lock',
      );
      await expect(findLockFileName('nested/mise.toml')).resolves.toBe(
        'nested/mise.lock',
      );
      await expect(findLockFileName('nested/mise.test.toml')).resolves.toBe(
        'nested/mise.test.lock',
      );
    });

    it('looks past configs that are not monorepo roots', async () => {
      mockConfigs({
        'mise.toml': rootConfig,
        'apps/mise.toml': 'monorepo_root = false',
        'apps/web/mise.toml': '',
      });
      await expect(findLockFileName('apps/web/mise.toml')).resolves.toBe(
        'mise.lock',
      );
    });

    it('uses the highest-precedence config that sets each setting', async () => {
      mockConfigs({
        '.mise.toml': '[monorepo]\nlockfile = true',
        'mise.toml': 'monorepo_root = true\n[monorepo]\nlockfile = false',
        'app/mise.toml': '',
      });
      await expect(findLockFileName('app/mise.toml')).resolves.toBe(
        'mise.lock',
      );
    });

    it.each`
      setting
      ${'lockfile = false'}
      ${''}
      ${'lockfile = "yes"'}
    `(
      'returns the lock file beside the config for a root with "$setting"',
      async ({ setting }) => {
        mockConfigs({
          'mise.toml': rootConfig,
          'app/mise.toml': `monorepo_root = true\n[monorepo]\n${setting}`,
          'app/web/mise.toml': '',
        });
        await expect(findLockFileName('app/web/mise.toml')).resolves.toBe(
          'app/web/mise.lock',
        );
      },
    );

    it('returns the lock file beside the config for an invalid root config', async () => {
      mockConfigs({ 'mise.toml': 'monorepo_root = ', 'app/mise.toml': '' });
      await expect(findLockFileName('app/mise.toml')).resolves.toBe(
        'app/mise.lock',
      );
    });
  });

  describe('getLockedVersion()', () => {
    const lockFileData: MiseLockFile = {
      tools: {
        node: [{ version: '20.11.0' }],
        python: [{ version: '3.10.17' }, { version: '3.11.12' }],
        'aqua:cli/cli': [{ version: '2.64.0' }],
        'ubi:cargo-bins/cargo-binstall': [{ version: '1.10.21' }],
      },
    };

    it.each`
      depName                            | expected
      ${'node'}                          | ${'20.11.0'}
      ${'core:node'}                     | ${'20.11.0'}
      ${'asdf:node'}                     | ${'20.11.0'}
      ${'python'}                        | ${'3.10.17'}
      ${'core:python'}                   | ${'3.10.17'}
      ${'aqua:cli/cli'}                  | ${'2.64.0'}
      ${'ubi:cargo-bins/cargo-binstall'} | ${'1.10.21'}
      ${'unknown'}                       | ${undefined}
      ${'core:unknown'}                  | ${undefined}
    `('returns $expected for $depName', ({ depName, expected }) => {
      expect(getLockedVersion(lockFileData, depName)).toBe(expected);
    });

    it('returns first version when multiple versions exist', () => {
      expect(getLockedVersion(lockFileData, 'python')).toBe('3.10.17');
    });

    it('selects the entry with a matching specifier', () => {
      const javaLockFileData: MiseLockFile = {
        tools: {
          java: [
            {
              version: 'temurin-25.0.4+101.0.LTS',
              specifiers: ['temurin-25'],
            },
            {
              version: 'oracle-graalvm-25.0.4.1.1',
              specifiers: ['oracle-graalvm-25'],
            },
          ],
        },
      };

      expect(
        getLockedVersion(javaLockFileData, 'java', 'oracle-graalvm-25'),
      ).toBe('oracle-graalvm-25.0.4.1.1');
    });

    it('matches a resolved version prefix for older lock files', () => {
      const javaLockFileData: MiseLockFile = {
        tools: {
          java: [
            { version: 'temurin-25.0.4+101.0.LTS' },
            { version: 'oracle-graalvm-25.0.4.1.1' },
          ],
        },
      };

      expect(
        getLockedVersion(javaLockFileData, 'java', 'oracle-graalvm-25'),
      ).toBe('oracle-graalvm-25.0.4.1.1');
    });

    it('handles tools with bracket options in name', () => {
      // depName from extraction has brackets stripped by regex,
      // so we test the full backend-qualified name
      expect(
        getLockedVersion(lockFileData, 'ubi:cargo-bins/cargo-binstall'),
      ).toBe('1.10.21');
    });
  });
});
