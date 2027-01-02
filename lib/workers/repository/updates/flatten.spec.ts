import { isNumber } from '@sindresorhus/is';
import { type RenovateConfig, partial } from '~test/util.ts';
import { getConfig } from '../../../config/defaults.ts';
import { logger } from '../../../logger/index.ts';
import type {
  LookupUpdate,
  PackageFile,
} from '../../../modules/manager/types.ts';
import type { SkipReason } from '../../../types/skip-reason.ts';
import { calculateMinimumReleaseAgeMs } from '../../../util/minimum-release-age.ts';
import { flattenUpdates, sanitizeDepName } from './flatten.ts';

vi.mock('../../../util/git/semantic.ts');

const DAY_MS = 24 * 60 * 60 * 1000;

let config: RenovateConfig;

beforeEach(() => {
  config = getConfig();
  config.errors = [];
  config.warnings = [];
});

describe('workers/repository/updates/flatten', () => {
  describe('sanitizeDepName()', () => {
    it('sanitizes urls', () => {
      expect(sanitizeDepName('https://some.host.name/a/path/to.git')).toBe(
        'https-some.host.name-a-path-to.git',
      );
    });

    it.each`
      depName                                                      | expected
      ${'https://user:token@git.example.com/org/repo'}             | ${'https-git.example.com-org-repo'}
      ${'https://glpat-0123456789abcdef@git.example.com/org/repo'} | ${'https-git.example.com-org-repo'}
      ${'https://token@git.example.com/org/repo'}                  | ${'https-tokengit.example.com-org-repo'}
      ${'https://${USER}@git.example.com/org/repo'}                | ${'https-git.example.com-org-repo'}
      ${'ssh://git@git.example.com/org/repo'}                      | ${'ssh-gitgit.example.com-org-repo'}
    `(
      'sanitizes url userinfo of $depName',
      ({ depName, expected }: { depName: string; expected: string }) => {
        expect(sanitizeDepName(depName)).toBe(expected);
      },
    );

    it('strips shell-style variable placeholders', () => {
      expect(sanitizeDepName('${DEPENDENCY_PROXY}python')).toBe('python');
      expect(sanitizeDepName('${DEPENDENCY_PROXY:-}python')).toBe('python');
      expect(sanitizeDepName('${DEPENDENCY_PROXY}/python')).toBe('python');
      expect(sanitizeDepName('${DEPENDENCY_PROXY:-}/python')).toBe('python');
      expect(sanitizeDepName('$CI_REGISTRY/image')).toBe('ci_registry-image');
    });
  });

  describe('flattenUpdates()', () => {
    it('flattens', async () => {
      // TODO #22198
      config.lockFileMaintenance!.enabled = true;
      config.packageRules = [
        {
          matchUpdateTypes: ['minor'],
          automerge: true,
        },
        {
          matchFileNames: ['frontend/package.json'],
          lockFileMaintenance: {
            enabled: false,
          },
        },
        {
          matchPackageNames: ['@monorepo/package'],
          sourceUrl: 'https://github.com/some/monorepo',
          sourceDirectory: "subfolder/{{ lookup (split packageName '/') 1 }}",
        },
      ];
      config.remediations = {
        'package-lock.json': [
          {
            datasoource: 'npm',
            depName: 'foo',
            currentVersion: '1.2.0',
            newVersion: '1.3.0',
            prBodyNotes: '',
          },
        ],
      };
      const packageFiles = {
        npm: [
          {
            packageFile: 'package.json',
            lockFiles: ['package-lock.json'],
            deps: [
              {
                depName: '@org/a',
                updates: [
                  {
                    newValue: '1.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
              },
              {
                depName: 'foo',
                updates: [
                  {
                    newValue: '2.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
              },
              {
                depName: '@monorepo/package',
                updates: [
                  {
                    newValue: '2.0.0',
                    sourceUrl: 'https://github.com/some/monorepo',
                    sourceDirectory:
                      "subfolder/{{ lookup (split depName '/') 1 }}",
                  },
                ],
              },
              {
                updateTypes: ['pin'],
                updates: [{ newValue: '2.0.0' }],
              },
              {
                depName: 'abc',
                updates: [
                  {
                    newName: 'def',
                    newValue: '2.0.0',
                    updateType: 'replacement',
                  },
                ],
              },
            ],
          },
          {
            packageFile: 'backend/package.json',
            deps: [
              {
                depName: 'bar',
                updates: [{ newValue: '3.0.0', sourceUrl: 3 }],
              },
            ],
          },
          {
            packageFile: 'frontend/package.json',
            deps: [{ depName: 'baz', updates: [{ newValue: '3.0.1' }] }],
          },
        ],
        dockerfile: [
          {
            packageFile: 'Dockerfile',
            deps: [
              {
                depName: 'amd64/node',
                language: 'docker',
                sourceUrl: 'https://github.com/nodejs/node',
                updates: [{ newValue: '10.0.1' }],
              },
            ],
          },
          {
            packageFile: 'Dockerfile',
            deps: [
              {
                depName: 'calico/node',
                language: 'docker',
                sourceUrl: 'https://calico.com',
                updates: [{ newValue: '3.2.0', updateType: 'minor' }],
              },
            ],
          },
        ],
        gomod: [
          {
            packageFile: 'go.mod',
            deps: [
              {
                depName: 'github.com/Parallels/docker-machine-parallels',
                updates: [{ newValue: '1.3.0' }],
              },
              {
                depName: 'gopkg.in/yaml.v2',
                updates: [{ newValue: '2.2.8', updateType: 'minor' }],
              },
              {
                depName: 'gopkg.in/warnings.v0',
                updates: [{ newValue: '0.1.3' }],
              },
              {
                depName: 'github.com/blang/semver',
                updates: [],
              },
            ],
          },
        ],
      };
      // @ts-expect-error -- TODO: fix types
      const res = await flattenUpdates(config, packageFiles);
      expect(res).toHaveLength(15);
      expect(
        res.every(
          (upgrade) =>
            upgrade.isLockFileMaintenance ??
            upgrade.isRemediation ??
            isNumber(upgrade.depIndex),
        ),
      ).toBeTrue();
      expect(res.find((update) => update.sourceRepoSlug)!.sourceRepoSlug).toBe(
        'org-repo',
      );
      expect(res.find((update) => update.sourceRepo)!.sourceRepo).toBe(
        'org/repo',
      );
      expect(res.find((update) => update.sourceRepoOrg)!.sourceRepoOrg).toBe(
        'org',
      );
      expect(res.find((update) => update.sourceRepoName)!.sourceRepoName).toBe(
        'repo',
      );
      expect(
        res.filter((update) => update.sourceRepoSlug)[1].sourceRepoSlug,
      ).toBe('org-repo');
      expect(res.filter((update) => update.sourceRepo)[1].sourceRepo).toBe(
        'org/repo',
      );
      expect(
        res.filter((update) => update.sourceRepoOrg)[1].sourceRepoOrg,
      ).toBe('org');
      expect(
        res.filter((update) => update.sourceRepoName)[1].sourceRepoName,
      ).toBe('repo');
      expect(
        res.find((update) => update.depName === '@monorepo/package'),
      ).toEqual(
        expect.objectContaining({
          depName: '@monorepo/package',
          sourceRepoOrg: 'some',
          sourceRepoName: 'monorepo',
          sourceRepo: 'some/monorepo',
          sourceRepoSlug: 'some-monorepo',
          sourceUrl: 'https://github.com/some/monorepo',
          sourceDirectory: 'subfolder/package',
        }),
      );
      expect(
        res.filter((update) => update.sourceRepoSlug)[3].sourceRepoSlug,
      ).toBe('nodejs-node');
      expect(res.filter((update) => update.sourceRepo)[3].sourceRepo).toBe(
        'nodejs/node',
      );
      expect(
        res.filter((update) => update.sourceRepoOrg)[3].sourceRepoOrg,
      ).toBe('nodejs');
      expect(
        res.filter((update) => update.sourceRepoName)[3].sourceRepoName,
      ).toBe('node');
      expect(
        res.filter(
          (r) =>
            r.updateType === 'lockFileMaintenance' && r.isLockFileMaintenance,
        ),
      ).toHaveLength(2);
      expect(res.filter((r) => r.isVulnerabilityAlert)).toHaveLength(1);
    });

    it('when a dependency is enabled=false, it is filtered', async () => {
      const packageFiles = {
        npm: [
          {
            packageFile: 'package.json',
            lockFiles: ['package-lock.json'],
            deps: [
              {
                depName: '@org/a',
                updates: [
                  {
                    newValue: '1.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
                enabled: false,
              },
              {
                depName: 'foo',
                updates: [
                  {
                    newValue: '2.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);
      expect(res).toHaveLength(1);
      expect(
        res.find((update) => update.depName === '@org/a'),
      ).not.toBeDefined();
      expect(res.find((update) => update.depName === 'foo')).toBeDefined();
    });

    it('when a skipReason is found on a dependency, it is filtered', async () => {
      const packageFiles = {
        npm: [
          {
            packageFile: 'package.json',
            lockFiles: ['package-lock.json'],
            deps: [
              {
                depName: '@org/a',
                updates: [
                  {
                    newValue: '1.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
                skipReason: 'disabled' as SkipReason,
              },
              {
                depName: 'foo',
                updates: [
                  {
                    newValue: '2.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);
      expect(res).toHaveLength(1);
      expect(
        res.find((update) => update.depName === '@org/a'),
      ).not.toBeDefined();
      expect(res.find((update) => update.depName === 'foo')).toBeDefined();
    });

    it('separates lockfile maintenance updates from other update types if grouping is applied', async () => {
      // TODO #22198
      config.lockFileMaintenance!.enabled = true;
      config.packageRules = [
        {
          matchUpdateTypes: ['major', 'lockFileMaintenance'],
          groupName: 'group-lock-major',
        },
      ];
      const packageFiles = {
        npm: [
          {
            packageFile: 'package.json',
            lockFiles: ['package-lock.json'],
            deps: [
              {
                depName: 'foo',
                updates: [
                  {
                    newValue: '2.0.0',
                    sourceUrl: 'https://github.com/org/repo',
                  },
                ],
                currentValue: '1.0.0',
              },
            ],
          },
        ],
      };
      const res = await flattenUpdates(config, packageFiles);
      expect(res).toHaveLength(2);
      const lockFileUpdate = res.find(
        (u) => u.updateType === 'lockFileMaintenance',
      );
      const regularUpdate = res.find(
        (u) => u.updateType !== 'lockFileMaintenance',
      );
      expect(lockFileUpdate!.branchName).toContain('lock-file-maintenance');
      expect(regularUpdate!.branchName).not.toContain('lock-file-maintenance');
      expect(lockFileUpdate!.branchName).not.toBe(regularUpdate!.branchName);
    });

    describe('lock file maintenance without lock files', () => {
      const dep = {
        depName: 'foo',
        currentValue: '1.0.0',
        updates: [{ newValue: '2.0.0' }],
      };

      beforeEach(() => {
        config.lockFileMaintenance!.enabled = true;
      });

      it('creates no update if the manager lists lock files and there are none', async () => {
        const res = await flattenUpdates(config, {
          bundler: [{ packageFile: 'Gemfile', deps: [dep] }],
        });
        expect(res).toHaveLength(1);
        expect(res.some((u) => u.isLockFileMaintenance)).toBe(false);
        expect(logger.debug).toHaveBeenCalledWith(
          'Skipping lock file maintenance of Gemfile: no lock file',
        );
      });

      it('creates the update if the manager lists lock files and there are some', async () => {
        const res = await flattenUpdates(config, {
          bundler: [
            {
              packageFile: 'Gemfile',
              lockFiles: ['Gemfile.lock'],
              deps: [dep],
            },
          ],
        });
        expect(res.some((u) => u.isLockFileMaintenance)).toBe(true);
      });

      it('creates the update if the manager does not list lock files', async () => {
        const res = await flattenUpdates(config, {
          gradle: [{ packageFile: 'build.gradle', deps: [dep] }],
        });
        expect(res.some((u) => u.isLockFileMaintenance)).toBe(true);
      });
    });

    describe('packageRules of the package file', () => {
      function packageFiles(): Record<string, PackageFile[]> {
        return {
          npm: [
            {
              packageFile: 'package.json',
              lockFiles: ['pnpm-lock.yaml'],
              packageRules: [
                {
                  matchDatasources: ['npm'],
                  minimumReleaseAgeExtracted: '3 days',
                },
                {
                  matchPackageNames: ['@myorg/*'],
                  minimumReleaseAgeExtracted: null,
                },
              ],
              deps: [
                {
                  depName: 'foo',
                  packageName: 'foo',
                  datasource: 'npm',
                  currentValue: '1.0.0',
                  updates: [{ newValue: '2.0.0', updateType: 'major' }],
                },
                {
                  depName: '@myorg/bar',
                  packageName: '@myorg/bar',
                  datasource: 'npm',
                  currentValue: '1.0.0',
                  updates: [{ newValue: '2.0.0', updateType: 'major' }],
                },
                {
                  depName: 'node',
                  packageName: 'node',
                  datasource: 'node-version',
                  currentValue: '20.0.0',
                  updates: [{ newValue: '22.0.0', updateType: 'major' }],
                },
              ],
            },
          ],
        };
      }

      it('set minimumReleaseAgeExtracted on the updates they match', async () => {
        config.lockFileMaintenance!.enabled = true;
        config.minimumReleaseAge = '1 day';
        config.minimumReleaseAgeBuffer = null;
        config.packageRules = [
          { matchPackageNames: ['foo'], minimumReleaseAge: '2 days' },
        ];

        const res = await flattenUpdates(config, packageFiles());

        expect(res).toMatchObject([
          {
            depName: 'foo',
            minimumReleaseAge: '2 days',
            minimumReleaseAgeExtracted: '3 days',
          },
          {
            depName: '@myorg/bar',
            minimumReleaseAge: '1 day',
            minimumReleaseAgeExtracted: null,
          },
          { depName: 'node', minimumReleaseAge: '1 day' },
          { updateType: 'lockFileMaintenance', minimumReleaseAge: '1 day' },
        ]);
        expect(res[2]).not.toHaveProperty('minimumReleaseAgeExtracted');
        expect(res[3]).not.toHaveProperty('minimumReleaseAgeExtracted');
        expect(res.map(calculateMinimumReleaseAgeMs)).toEqual([
          3 * DAY_MS,
          DAY_MS,
          DAY_MS,
          DAY_MS,
        ]);
      });

      it('do not hold back a vulnerability alert', async () => {
        config.packageRules = [
          { matchPackageNames: ['foo'], isVulnerabilityAlert: true },
        ];

        const res = await flattenUpdates(config, packageFiles());

        expect(res[0]).toMatchObject({
          depName: 'foo',
          isVulnerabilityAlert: true,
          minimumReleaseAgeExtracted: '3 days',
        });
        expect(calculateMinimumReleaseAgeMs(res[0])).toBe(0);
      });
    });

    it('passes the minimumReleaseAge before packageRules as minimumReleaseAgeRepository', async () => {
      config.minimumReleaseAge = '3 days';
      config.packageRules = [
        { matchUpdateTypes: ['major'], minimumReleaseAge: '14 days' },
      ];
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: 'foo',
                currentValue: '1.0.0',
                updates: [{ newValue: '2.0.0', updateType: 'major' }],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);

      expect(res).toMatchObject([
        {
          depName: 'foo',
          minimumReleaseAge: '14 days',
          minimumReleaseAgeRepository: '3 days',
        },
      ]);
    });

    it('passes minimumReleaseAgePackageManager of the manager config', async () => {
      config.minimumReleaseAgePackageManager = '1 day';
      // @ts-expect-error -- managers are not defined on RenovateConfig
      config.npm = { minimumReleaseAgePackageManager: '7 days' };
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: 'foo',
                currentValue: '1.0.0',
                updates: [{ newValue: '2.0.0', updateType: 'major' }],
              },
            ],
          },
        ],
        cargo: [
          {
            packageFile: 'Cargo.toml',
            deps: [
              {
                depName: 'bar',
                currentValue: '1.0.0',
                updates: [{ newValue: '2.0.0', updateType: 'major' }],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);

      expect(res).toMatchObject([
        { depName: 'foo', minimumReleaseAgePackageManager: '7 days' },
        { depName: 'bar', minimumReleaseAgePackageManager: '1 day' },
      ]);
    });

    it('ignores minimumReleaseAgePackageManager and minimumReleaseAgePackageManagerSync of rules', async () => {
      // @ts-expect-error -- managers are not defined on RenovateConfig
      config.npm = {
        minimumReleaseAgePackageManager: '3 days',
        minimumReleaseAgePackageManagerSync: true,
      };
      config.packageRules = [
        {
          matchPackageNames: ['*'],
          minimumReleaseAgePackageManager: '14 days',
          minimumReleaseAgePackageManagerSync: false,
        },
      ];
      config.lockFileMaintenance = {
        enabled: true,
        minimumReleaseAgePackageManager: '7 days',
        minimumReleaseAgePackageManagerSync: false,
      };
      config.vulnerabilityAlerts = {
        minimumReleaseAgePackageManager: '7 days',
        minimumReleaseAgePackageManagerSync: false,
      };
      config.remediations = {
        'package-lock.json': [
          { depName: 'bar', currentVersion: '1.0.0', newVersion: '1.0.1' },
        ],
      };
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            lockFiles: ['package-lock.json'],
            deps: [
              {
                depName: 'foo',
                currentValue: '1.0.0',
                updates: [{ newValue: '2.0.0', updateType: 'major' }],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);

      expect(res).toMatchObject([
        {
          depName: 'foo',
          minimumReleaseAgePackageManager: '3 days',
          minimumReleaseAgePackageManagerSync: true,
        },
        {
          isLockFileMaintenance: true,
          minimumReleaseAgePackageManager: '3 days',
          minimumReleaseAgePackageManagerSync: true,
        },
        {
          depName: 'bar',
          isRemediation: true,
          minimumReleaseAgePackageManager: '3 days',
          minimumReleaseAgePackageManagerSync: true,
        },
      ]);
    });

    describe('hasAttestation is taken from the current value', () => {
      it.each([[true], [false], [undefined]])(
        'current attestation %s, new attestation %s',
        async (currentAttestation) => {
          config = getConfig(); // HACK
          const packageFiles: Record<string, PackageFile[]> = {
            npm: [
              {
                packageFile: 'package.json',
                deps: [
                  {
                    depName: 'foo',
                    currentValue: '1.0.0',
                    hasAttestation: currentAttestation,
                    updates: [
                      {
                        newValue: '2.0.0',
                        // but the new update may have a different value
                        hasAttestation: false,
                      },
                    ],
                  },
                ],
              },
            ],
          };
          const res = await flattenUpdates(config, packageFiles);
          expect(res).toHaveLength(1);
          expect(res[0].hasAttestation).toEqual(currentAttestation);
        },
      );
    });

    it('uses the Python commit message topic for pyenv instead of the Docker one', async () => {
      const res = await flattenUpdates(config, {
        pyenv: [
          {
            packageFile: '.python-version',
            deps: [
              {
                depName: 'python',
                currentValue: '3.13',
                datasource: 'docker',
                updates: [{ newValue: '3.14', updateType: 'minor' }],
              },
            ],
          },
        ],
      });
      expect(res).toHaveLength(1);
      expect(res[0].commitMessageTopic).toBe('Python');
    });

    it('keeps a commit message topic set by a user packageRule for pyenv', async () => {
      config.packageRules = [
        { matchManagers: ['pyenv'], commitMessageTopic: 'Python runtime' },
      ];
      const res = await flattenUpdates(config, {
        pyenv: [
          {
            packageFile: '.python-version',
            deps: [
              {
                depName: 'python',
                currentValue: '3.13',
                datasource: 'docker',
                updates: [{ newValue: '3.14', updateType: 'minor' }],
              },
            ],
          },
        ],
      });
      expect(res).toHaveLength(1);
      expect(res[0].commitMessageTopic).toBe('Python runtime');
    });

    it('keeps a user commit message topic for pyenv that mentions Docker tag', async () => {
      config.packageRules = [
        {
          matchManagers: ['pyenv'],
          commitMessageTopic: 'Python Docker tag image',
        },
      ];
      const res = await flattenUpdates(config, {
        pyenv: [
          {
            packageFile: '.python-version',
            deps: [
              {
                depName: 'python',
                currentValue: '3.13',
                datasource: 'docker',
                updates: [{ newValue: '3.14', updateType: 'minor' }],
              },
            ],
          },
        ],
      });
      expect(res).toHaveLength(1);
      expect(res[0].commitMessageTopic).toBe('Python Docker tag image');
    });

    it('merges dependency managerData into package file managerData', async () => {
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            managerData: {
              hasPackageManager: true,
              yarnLock: 'yarn.lock',
            },
            deps: [
              {
                depName: 'axios',
                depType: 'resolutions',
                managerData: { key: 'axios@0.22.0' },
                updates: [{ newValue: '1.0.0' }],
              },
            ],
          },
        ],
      };
      const res = await flattenUpdates(config, packageFiles);
      expect(res).toHaveLength(1);
      expect(res[0].managerData).toEqual({
        hasPackageManager: true,
        yarnLock: 'yarn.lock',
        key: 'axios@0.22.0',
      });
      expect(packageFiles.npm[0].managerData).toEqual({
        hasPackageManager: true,
        yarnLock: 'yarn.lock',
      });
    });

    it('skips replacement update when replacement already exists as sibling dep', async () => {
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: '@material-ui/core',
                updates: [
                  {
                    newName: '@mui/material',
                    newValue: '^5.0.0',
                    updateType: 'replacement',
                  },
                ],
              },
              {
                depName: '@mui/material',
                updates: [
                  {
                    newValue: '^6.2.0',
                    updateType: 'minor',
                  },
                ],
              },
            ],
          },
        ],
      };
      const res = await flattenUpdates(config, packageFiles);
      expect(
        res.find((update) => update.depName === '@material-ui/core'),
      ).toBeUndefined();
      expect(
        res.find((update) => update.depName === '@mui/material'),
      ).toBeDefined();
    });

    it('skips replacement update when sibling packageName matches newName', async () => {
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: 'old-pkg',
                updates: [
                  {
                    newName: '@scope/new-pkg',
                    newValue: '^2.0.0',
                    updateType: 'replacement',
                  },
                ],
              },
              {
                depName: 'alias',
                packageName: '@scope/new-pkg',
                updates: [
                  {
                    newValue: '^3.0.0',
                    updateType: 'minor',
                  },
                ],
              },
            ],
          },
        ],
      };
      const res = await flattenUpdates(config, packageFiles);
      expect(
        res.find((update) => update.depName === 'old-pkg'),
      ).toBeUndefined();
      expect(res.find((update) => update.depName === 'alias')).toBeDefined();
    });

    it('skips replacement updates for bun catalog entries only', async () => {
      const updates: LookupUpdate[] = [
        { newName: 'new-pkg', newValue: '^2.0.0', updateType: 'replacement' },
        { newValue: '^1.1.0', updateType: 'minor' },
      ];
      const packageFiles: Record<string, PackageFile[]> = {
        bun: [
          {
            packageFile: 'package.json',
            deps: [
              { depName: 'a', depType: 'bun.catalog.default', updates },
              { depName: 'b', depType: 'bun.catalog.testing', updates },
              { depName: 'c', depType: 'dependencies', updates },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);

      expect(
        res.map(({ depName, updateType }) => ({ depName, updateType })),
      ).toEqual([
        { depName: 'a', updateType: 'minor' },
        { depName: 'b', updateType: 'minor' },
        { depName: 'c', updateType: 'replacement' },
        { depName: 'c', updateType: 'minor' },
      ]);
    });

    it('does not detect semantic commits when they are already decided', async () => {
      config.semanticCommits = 'enabled';
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: 'some-dep',
                updates: [{ newValue: '^2.0.0', updateType: 'minor' }],
              },
            ],
          },
        ],
      };

      const res = await flattenUpdates(config, packageFiles);

      expect(res).toHaveLength(1);
      expect(res[0].semanticCommits).toBe('enabled');
    });

    describe('vulnerabilityAlerts concurrent limits', () => {
      const packageFiles: Record<string, PackageFile[]> = {
        npm: [
          {
            packageFile: 'package.json',
            deps: [
              {
                depName: 'some-dep',
                packageName: 'some-dep',
                updates: [{ newValue: '^2.0.0', updateType: 'minor' }],
              },
            ],
          },
        ],
      };

      beforeEach(() => {
        config.prConcurrentLimit = 10;
        config.packageRules = [
          { matchPackageNames: ['some-dep'], isVulnerabilityAlert: true },
        ];
      });

      it('applies prConcurrentLimit to updates marked by a packageRule', async () => {
        config.vulnerabilityAlerts = partial<RenovateConfig>({
          prConcurrentLimit: 1,
        });

        const res = await flattenUpdates(config, packageFiles);

        expect(res).toHaveLength(1);
        expect(res[0].prConcurrentLimit).toBe(1);
        expect(res[0].branchConcurrentLimit).toBe(config.branchConcurrentLimit);
      });

      it('applies branchConcurrentLimit to updates marked by a packageRule', async () => {
        config.vulnerabilityAlerts = partial<RenovateConfig>({
          branchConcurrentLimit: 2,
        });

        const res = await flattenUpdates(config, packageFiles);

        expect(res).toHaveLength(1);
        expect(res[0].branchConcurrentLimit).toBe(2);
        expect(res[0].prConcurrentLimit).toBe(10);
      });

      it('keeps the repository-wide limit for regular updates', async () => {
        config.packageRules = [];
        config.vulnerabilityAlerts = partial<RenovateConfig>({
          prConcurrentLimit: 1,
          branchConcurrentLimit: 2,
        });

        const res = await flattenUpdates(config, packageFiles);

        expect(res).toHaveLength(1);
        expect(res[0].prConcurrentLimit).toBe(10);
        expect(res[0].branchConcurrentLimit).toBe(config.branchConcurrentLimit);
      });
    });
  });
});
