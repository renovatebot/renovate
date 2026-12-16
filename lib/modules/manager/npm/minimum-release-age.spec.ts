import { fs } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { resolveConstraint } from '../../../util/exec/containerbase.ts';
import type { NpmrcPackageFile } from '../types.ts';
import { setPnpmMinimumReleaseAge } from './extract/pnpm-minimum-release-age.ts';
import { enforcesMinimumReleaseAge } from './minimum-release-age.ts';
import type { NpmManagerData } from './types.ts';

vi.mock('../../../util/fs/index.ts');
vi.mock('../../../util/exec/containerbase.ts', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../util/exec/containerbase.ts')
  >()),
  resolveConstraint: vi.fn(),
}));

const npmLockManagerData: NpmManagerData = {
  npmLock: 'some-dir/package-lock.json',
};

describe('modules/manager/npm/minimum-release-age', () => {
  describe('enforcesMinimumReleaseAge()', () => {
    it.each`
      managerData
      ${undefined}
      ${{}}
      ${{ hasPackageManager: true }}
    `(
      'returns true without a lock file: $managerData',
      async ({ managerData }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData,
            minimumReleaseAgePackageManagerSync: true,
            minimumReleaseAge: '3 days',
            packageFile: 'some-dir/package.json',
          }),
        ).resolves.toBeTrue();
      },
    );

    it.each`
      managerData
      ${{ ...npmLockManagerData, yarnLock: 'some-dir/yarn.lock' }}
      ${{ ...npmLockManagerData, pnpmLockFile: 'some-dir/pnpm-lock.yaml' }}
      ${{ pnpmLockFile: 'some-dir/pnpm-lock.yaml', yarnLock: 'some-dir/yarn.lock' }}
    `(
      'returns false with several lock files: $managerData',
      async ({ managerData }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData,
            minimumReleaseAgePackageManagerSync: true,
            minimumReleaseAge: '3 days',
          }),
        ).resolves.toBeFalse();
      },
    );

    it.each`
      minimumReleaseAge | npmrc                                  | expected
      ${'3 days'}       | ${undefined}                           | ${true}
      ${'0 days'}       | ${undefined}                           | ${false}
      ${'3 days'}       | ${'before=2026-06-01T00:00:00.000Z\n'} | ${true}
      ${null}           | ${'before=2026-06-01T00:00:00.000Z\n'} | ${true}
      ${null}           | ${undefined}                           | ${false}
      ${'bananas'}      | ${undefined}                           | ${false}
    `(
      'returns $expected with --before for minimumReleaseAge=$minimumReleaseAge and npmrc=$npmrc',
      async ({ minimumReleaseAge, npmrc, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge,
            npmrc,
          }),
        ).resolves.toBe(expected);
      },
    );

    it.each`
      npmrcFileName        | expected
      ${'some-dir/.npmrc'} | ${true}
      ${'.npmrc'}          | ${false}
    `(
      'returns $expected for a before in the .npmrc $npmrcFileName',
      async ({ npmrcFileName, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: { ...npmLockManagerData, npmrcFileName },
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: null,
            npmrc: 'before=2026-06-01T00:00:00.000Z\n',
          }),
        ).resolves.toBe(expected);
      },
    );

    it('returns false without minimumReleaseAgePackageManagerSync', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: npmLockManagerData,
          minimumReleaseAge: '3 days',
          minimumReleaseAgeRepository: '3 days',
        }),
      ).resolves.toBeFalse();
    });

    it('reads the repository minimumReleaseAge outside lock file maintenance', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: npmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          minimumReleaseAge: '3 days',
          minimumReleaseAgeRepository: '1 day',
          npmrc: 'min-release-age=2\n',
          constraints: { npm: '11.10.0' },
        }),
      ).resolves.toBeTrue();
    });

    describe('with min-release-age in .npmrc', () => {
      const npmrc = 'min-release-age=3\n';

      it.each`
        constraint     | expected
        ${'11.10.0'}   | ${true}
        ${'>=11.10.0'} | ${true}
        ${'^11.12.0'}  | ${true}
        ${'11.9.0'}    | ${false}
        ${'>=10'}      | ${false}
        ${'^11'}       | ${false}
        ${'bananas'}   | ${false}
      `(
        'returns $expected for the npm constraint $constraint',
        async ({ constraint, expected }) => {
          await expect(
            enforcesMinimumReleaseAge({
              managerData: npmLockManagerData,
              minimumReleaseAgePackageManagerSync: true,
              isLockFileMaintenance: true,
              minimumReleaseAge: '3 days',
              npmrc,
              constraints: { npm: constraint },
            }),
          ).resolves.toBe(expected);
        },
      );

      it('does not read the package.json in the working tree', async () => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '1 day',
            npmrc,
            extractedConstraints: { npm: '>=10' },
          }),
        ).resolves.toBeFalse();
        expect(fs.readLocalFile).not.toHaveBeenCalled();
      });

      it('uses the extracted npm constraint', async () => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            npmrc,
            extractedConstraints: { npm: '>=11.10.0' },
          }),
        ).resolves.toBeTrue();
      });

      it('returns false without an npm constraint', async () => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            npmrc,
          }),
        ).resolves.toBeFalse();
      });

      it('returns false if minimumReleaseAge is longer than min-release-age', async () => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '5 days',
            npmrc,
            constraints: { npm: '11.10.0' },
          }),
        ).resolves.toBeFalse();
      });
    });
  });

  describe('enforcesMinimumReleaseAge() for pnpm', () => {
    const pnpmLockManagerData: NpmManagerData = {
      pnpmLockFile: 'some-dir/pnpm-lock.yaml',
    };

    it.each`
      constraint     | expected
      ${'10.17.0'}   | ${true}
      ${'^10.17.0'}  | ${true}
      ${'10.16.0'}   | ${false}
      ${'11.0.4'}    | ${true}
      ${'>=11.0.4'}  | ${false}
      ${'^11.28.0'}  | ${true}
      ${'^12.0.0'}   | ${false}
      ${'12.3.0'}    | ${true}
      ${'>=12.3.0'}  | ${true}
      ${'10.15.1'}   | ${false}
      ${'>=10'}      | ${false}
      ${'11.0.3'}    | ${false}
      ${'^11.0.0'}   | ${false}
      ${'>=10.17.0'} | ${false}
      ${'bananas'}   | ${false}
    `(
      'returns $expected for the pnpm constraint $constraint',
      async ({ constraint, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: pnpmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '3 days',
            constraints: { pnpm: constraint },
          }),
        ).resolves.toBe(expected);
      },
    );

    it.each`
      minimumReleaseAge | workspace                                                      | expected
      ${null}           | ${{ minimumReleaseAge: 1440 }}                                 | ${true}
      ${'0 days'}       | ${{ minimumReleaseAge: 1440 }}                                 | ${true}
      ${null}           | ${undefined}                                                   | ${false}
      ${'bananas'}      | ${{ minimumReleaseAge: 0 }}                                    | ${false}
      ${'3 days'}       | ${{ minimumReleaseAgeStrict: false }}                          | ${false}
      ${null}           | ${{ minimumReleaseAge: 1440, minimumReleaseAgeStrict: false }} | ${false}
      ${'3 days'}       | ${{ minimumReleaseAgeStrict: true }}                           | ${true}
    `(
      'returns $expected for minimumReleaseAge=$minimumReleaseAge and workspace=$workspace',
      async ({ minimumReleaseAge, workspace, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: {
              ...pnpmLockManagerData,
              pnpmMinimumReleaseAge: workspace,
            },
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge,
            constraints: { pnpm: '10.17.0' },
          }),
        ).resolves.toBe(expected);
      },
    );

    it('returns true for a pnpm-workspace.yaml with minimumReleaseAgeExclude', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) =>
        Promise.resolve(
          fileName === 'some-dir/pnpm-workspace.yaml'
            ? "minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - '@myorg/*'\n"
            : null,
        ),
      );
      const packageFile: Partial<NpmrcPackageFile<NpmManagerData>> = {
        packageFile: 'some-dir/package.json',
        managerData: { ...pnpmLockManagerData },
      };
      await setPnpmMinimumReleaseAge([packageFile], {});

      await expect(
        enforcesMinimumReleaseAge({
          managerData: packageFile.managerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          constraints: { pnpm: '10.17.0' },
        }),
      ).resolves.toBeTrue();
    });

    it('does not read the pnpm-workspace.yaml in the working tree', async () => {
      fs.readLocalFile.mockResolvedValue('minimumReleaseAgeStrict: false\n');

      await expect(
        enforcesMinimumReleaseAge({
          managerData: pnpmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { pnpm: '10.17.0' },
        }),
      ).resolves.toBeTrue();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });

    it.each`
      pnpm         | npmrcMinimumReleaseAge | expected
      ${'10.17.0'} | ${1440}                | ${true}
      ${'10.17.0'} | ${0}                   | ${false}
      ${'10.17.0'} | ${undefined}           | ${false}
      ${'11.0.4'}  | ${1440}                | ${false}
    `(
      'returns $expected for pnpm $pnpm with the .npmrc minimum-release-age $npmrcMinimumReleaseAge and no minimumReleaseAge',
      async ({ pnpm, npmrcMinimumReleaseAge, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: {
              ...pnpmLockManagerData,
              pnpmMinimumReleaseAge: { npmrcMinimumReleaseAge },
            },
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            constraints: { pnpm },
          }),
        ).resolves.toBe(expected);
      },
    );

    it('reads the pnpm constraint of the lock file for a package file without its own', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            ...pnpmLockManagerData,
            pnpmMinimumReleaseAge: { pnpmConstraint: '10.17.0' },
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          packageFile: 'some-dir/pkgs/a/package.json',
        }),
      ).resolves.toBeTrue();
    });

    it('prefers the configured pnpm constraint over the one of the lock file', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            ...pnpmLockManagerData,
            pnpmMinimumReleaseAge: { pnpmConstraint: '10.17.0' },
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { pnpm: '10.16.0' },
        }),
      ).resolves.toBeFalse();
    });

    it('does not derive the pnpm constraint from the package.json in the working tree', async () => {
      fs.readLocalFile.mockResolvedValue(
        JSON.stringify({ packageManager: 'pnpm@11.28.7' }),
      );

      await expect(
        enforcesMinimumReleaseAge({
          managerData: pnpmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '1 day',
          extractedConstraints: { pnpm: '>=9' },
        }),
      ).resolves.toBeFalse();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });

    it('returns false without a pnpm constraint', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: pnpmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '1 day',
        }),
      ).resolves.toBeFalse();
    });
  });

  describe('enforcesMinimumReleaseAge() for Yarn', () => {
    const yarnLockManagerData: NpmManagerData = {
      yarnLock: 'some-dir/yarn.lock',
    };

    it.each`
      constraint    | expected
      ${'4.10.0'}   | ${true}
      ${'^4.12.0'}  | ${true}
      ${'>=4.10.0'} | ${true}
      ${'4.9.4'}    | ${false}
      ${'^4.0.0'}   | ${false}
      ${'^1.22.0'}  | ${false}
      ${'bananas'}  | ${false}
      ${undefined}  | ${false}
    `(
      'returns $expected for the Yarn constraint $constraint',
      async ({ constraint, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: yarnLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '3 days',
            constraints: { yarn: constraint },
          }),
        ).resolves.toBe(expected);
      },
    );

    it.each`
      yarn         | minimumReleaseAge | settings                                              | expected
      ${'4.12.0'}  | ${null}           | ${{ npmMinimalAgeGate: 1440 }}                        | ${true}
      ${'4.12.0'}  | ${'0 days'}       | ${{ npmMinimalAgeGate: 1440 }}                        | ${true}
      ${'4.12.0'}  | ${null}           | ${undefined}                                          | ${false}
      ${'4.15.0'}  | ${null}           | ${undefined}                                          | ${true}
      ${'^4.12.0'} | ${null}           | ${undefined}                                          | ${false}
      ${'4.15.0'}  | ${null}           | ${{ npmMinimalAgeGate: 0 }}                           | ${false}
      ${'4.12.0'}  | ${'3 days'}       | ${{ npmScopes: { myorg: 4320 } }}                     | ${true}
      ${'4.12.0'}  | ${'3 days'}       | ${{ npmScopes: { myorg: 1440 } }}                     | ${false}
      ${'4.12.0'}  | ${null}           | ${{ npmMinimalAgeGate: 60, npmScopes: { myorg: 0 } }} | ${false}
      ${'4.12.0'}  | ${'3 days'}       | ${{ npmScopes: { myorg: null } }}                     | ${true}
      ${'4.17.0'}  | ${'3 days'}       | ${{ npmScopes: { myorg: null } }}                     | ${false}
      ${'4.17.0'}  | ${'1 day'}        | ${{ npmScopes: { myorg: null } }}                     | ${true}
      ${'4.12.0'}  | ${'3 days'}       | ${{ hasNpmPreapprovedPackages: true }}                | ${false}
    `(
      'returns $expected for Yarn $yarn, minimumReleaseAge=$minimumReleaseAge and settings=$settings',
      async ({ yarn, minimumReleaseAge, settings, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: {
              ...yarnLockManagerData,
              yarnMinimalAgeGate: settings,
            },
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge,
            constraints: { yarn },
          }),
        ).resolves.toBe(expected);
      },
    );

    it.each`
      yarnVersion  | yarnConstraint | expected
      ${'4.12.0'}  | ${'^4'}        | ${true}
      ${'4.9.0'}   | ${'^4'}        | ${false}
      ${'4.12.0'}  | ${'^3'}        | ${true}
      ${undefined} | ${'^4'}        | ${false}
    `(
      'uses the Yarn version $yarnVersion over the constraint $yarnConstraint: $expected',
      async ({ yarnVersion, yarnConstraint, expected }) => {
        await expect(
          enforcesMinimumReleaseAge({
            managerData: {
              ...yarnLockManagerData,
              yarnMinimalAgeGate: { yarnVersion, yarnConstraint },
            },
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '3 days',
          }),
        ).resolves.toBe(expected);
      },
    );

    it('counts the Yarn default age of the Yarn version', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            ...yarnLockManagerData,
            yarnMinimalAgeGate: { yarnVersion: '4.15.0', yarnConstraint: '^4' },
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
        }),
      ).resolves.toBeTrue();
    });

    it('reads the Yarn constraint of the lock file for a package file without its own', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            ...yarnLockManagerData,
            yarnMinimalAgeGate: { yarnConstraint: '4.12.0' },
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          packageFile: 'some-dir/.yarnrc.yml',
        }),
      ).resolves.toBeTrue();
    });

    it('prefers the configured Yarn constraint over the one of the lock file', async () => {
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            ...yarnLockManagerData,
            yarnMinimalAgeGate: { yarnConstraint: '4.12.0' },
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { yarn: '4.9.4' },
        }),
      ).resolves.toBeFalse();
    });

    it('does not read the .yarnrc.yml in the working tree', async () => {
      fs.readLocalFile.mockResolvedValue(
        'npmScopes:\n  myorg:\n    npmMinimalAgeGate: 0\n',
      );

      await expect(
        enforcesMinimumReleaseAge({
          managerData: yarnLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { yarn: '4.12.0' },
        }),
      ).resolves.toBeTrue();
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });
  });

  describe('with the version which Renovate installs', () => {
    const resolve = vi.mocked(resolveConstraint);

    // the parent Node is resolved first, the package manager second
    function resolveTool(version: string): void {
      resolve.mockImplementation(({ toolName }) =>
        Promise.resolve(toolName === 'node' ? '22.0.0' : version),
      );
    }

    beforeEach(() => {
      GlobalConfig.set({ binarySource: 'docker' });
    });

    afterEach(() => {
      GlobalConfig.reset();
    });

    it.each`
      constraint | resolved     | expected
      ${'<12'}   | ${'11.21.1'} | ${true}
      ${'<11.5'} | ${'11.4.2'}  | ${false}
    `(
      'npm: returns $expected for $constraint resolving to $resolved',
      async ({ constraint, resolved, expected }) => {
        resolveTool(resolved);
        await expect(
          enforcesMinimumReleaseAge({
            managerData: npmLockManagerData,
            minimumReleaseAgePackageManagerSync: true,
            isLockFileMaintenance: true,
            minimumReleaseAge: '3 days',
            npmrc: 'min-release-age=3\n',
            constraints: { npm: constraint },
          }),
        ).resolves.toBe(expected);
      },
    );

    it('npm: returns false with binarySource=global', async () => {
      GlobalConfig.set({ binarySource: 'global' });
      await expect(
        enforcesMinimumReleaseAge({
          managerData: npmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          npmrc: 'min-release-age=3\n',
          constraints: { npm: '<12' },
        }),
      ).resolves.toBeFalse();
      expect(resolve).not.toHaveBeenCalled();
    });

    it('npm: returns false without an npm constraint, as Renovate uses the npm of Node', async () => {
      resolveTool('11.21.1');

      await expect(
        enforcesMinimumReleaseAge({
          managerData: npmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          npmrc: 'min-release-age=3\n',
        }),
      ).resolves.toBeFalse();
      expect(resolve).not.toHaveBeenCalled();
    });

    it('npm: returns false if the version cannot be resolved', async () => {
      resolve.mockRejectedValueOnce(new Error('No tool releases found.'));
      await expect(
        enforcesMinimumReleaseAge({
          managerData: npmLockManagerData,
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          npmrc: 'min-release-age=3\n',
          constraints: { npm: '<12' },
        }),
      ).resolves.toBeFalse();
    });

    it('npm: resolves Node from the constraint derived at extraction, like from the .nvmrc', async () => {
      // npm 11 requires Node ^20.17.0 || >=22.9.0, so Node 18 gets npm 10,
      // which ignores min-release-age
      resolve.mockImplementation(({ toolName, constraint }, resolved) => {
        if (toolName === 'node') {
          return Promise.resolve(constraint === '18' ? '18.20.8' : '22.0.0');
        }
        return Promise.resolve(
          resolved?.node === '18.20.8' ? '10.9.2' : '11.21.1',
        );
      });
      const config = {
        managerData: npmLockManagerData,
        minimumReleaseAgePackageManagerSync: true,
        isLockFileMaintenance: true,
        minimumReleaseAge: '3 days',
        npmrc: 'min-release-age=3\n',
        constraints: { npm: '<12' },
      };
      await expect(
        enforcesMinimumReleaseAge({
          ...config,
          managerData: { ...npmLockManagerData, nodeConstraint: '18' },
        }),
      ).resolves.toBeFalse();
      expect(resolve).toHaveBeenCalledWith({
        toolName: 'node',
        constraint: '18',
      });
      await expect(enforcesMinimumReleaseAge(config)).resolves.toBeTrue();
    });

    it('pnpm: resolves Node from the constraint derived at extraction', async () => {
      resolve.mockImplementation(({ toolName }) =>
        Promise.resolve(toolName === 'node' ? '20.0.0' : '11.28.0'),
      );
      await expect(
        enforcesMinimumReleaseAge({
          managerData: {
            pnpmLockFile: 'some-dir/pnpm-lock.yaml',
            nodeConstraint: '20',
          },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { pnpm: '<12' },
        }),
      ).resolves.toBeTrue();
      expect(resolve).toHaveBeenCalledWith({
        toolName: 'node',
        constraint: '20',
      });
    });

    it('pnpm: uses the version which Renovate installs', async () => {
      resolveTool('11.28.0');
      await expect(
        enforcesMinimumReleaseAge({
          managerData: { pnpmLockFile: 'some-dir/pnpm-lock.yaml' },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { pnpm: '<12' },
        }),
      ).resolves.toBeTrue();
      resolveTool('10.15.0');
      await expect(
        enforcesMinimumReleaseAge({
          managerData: { pnpmLockFile: 'some-dir/pnpm-lock.yaml' },
          minimumReleaseAgePackageManagerSync: true,
          isLockFileMaintenance: true,
          minimumReleaseAge: '3 days',
          constraints: { pnpm: '<10.16' },
        }),
      ).resolves.toBeFalse();
    });
  });
});
