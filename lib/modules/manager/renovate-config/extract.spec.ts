import { codeBlock } from 'common-tags';
import { logger } from '~test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import { presetSources } from '../../../config/presets/index.ts';
import { extractPackageFile } from './index.ts';

describe('modules/manager/renovate-config/extract', () => {
  describe('extractPackageFile()', () => {
    it('returns null for empty file', () => {
      expect(extractPackageFile('', 'renovate.json')).toBeNull();
    });

    it('returns null for invalid file', () => {
      expect(
        extractPackageFile('this-is-not-json-object', 'renovate.json'),
      ).toBeNull();
    });

    describe('presets', () => {
      it('returns null for a config file without presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "draftPR": true
            }
          `,
            'renovate.json',
          ),
        ).toBeNull();
        expect(logger.logger.warn).not.toHaveBeenCalled();
        expect(logger.logger.info).not.toHaveBeenCalled();
        expect(logger.logger.debug).not.toHaveBeenCalled();
      });

      it('returns null for a config file only contains built-in presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": ["config:recommended", ":label(test)", "helpers:pinGitHubActionDigests"]
            }
          `,
            'renovate.json',
          ),
        ).toBeNull();
        expect(logger.logger.warn).not.toHaveBeenCalled();
        expect(logger.logger.info).not.toHaveBeenCalled();
        expect(logger.logger.debug).not.toHaveBeenCalled();
      });

      it('provides skipReason for unsupported preset sources', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "fastcore",
                "http://my.server/users/me/repos/renovate-presets/raw/default.json"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              depName: 'renovate-config-fastcore',
              skipReason: 'unsupported-datasource',
            },
            {
              depName:
                'http://my.server/users/me/repos/renovate-presets/raw/default.json',
              skipReason: 'unsupported-datasource',
            },
          ],
        });
      });

      it('provides skipReason for relative presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": ["./system/registries", "../shared", "/security/base"]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              depName: './system/registries',
              skipReason: 'unsupported-datasource',
            },
            {
              depName: '../shared',
              skipReason: 'unsupported-datasource',
            },
            {
              depName: '/security/base',
              skipReason: 'unsupported-datasource',
            },
          ],
        });
      });

      it('provides skipReason for malformed presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": ["./foo#1.2.3", "github>abc/foo#1.2.3"]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              depName: './foo#1.2.3',
              skipReason: 'invalid-value',
            },
            {
              datasource: 'github-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
          ],
        });

        expect(logger.logger.debug).toHaveBeenCalledWith(
          { preset: './foo#1.2.3', err: expect.any(Error) },
          'Failed to parse preset',
        );
      });

      it('ignores templated presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": ["local>{{ env.PRESET_REPO }}:python-312", "github>abc/foo#1.2.3"]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      it('provides skipReason for presets without versions', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "github>abc/foo",
                "gitlab>abc/bar:xyz",
                "gitea>cde/foo//path/xyz",
                "forgejo>cde/bar//path/xyz"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              depName: 'abc/foo',
              skipReason: 'unspecified-version',
            },
            {
              depName: 'abc/bar',
              skipReason: 'unspecified-version',
            },
            {
              depName: 'cde/foo',
              skipReason: 'unspecified-version',
            },
            {
              depName: 'cde/bar',
              skipReason: 'unspecified-version',
            },
          ],
        });
      });

      it('extracts from a config file with GitHub hosted presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "github>abc/foo#1.2.3",
                "github>abc/bar:xyz#1.2.3",
                "github>cde/foo//path/xyz#1.2.3",
                "github>cde/bar:xyz/sub#1.2.3"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'github-tags',
              depName: 'abc/bar',
              currentValue: '1.2.3',
            },
            {
              datasource: 'github-tags',
              depName: 'cde/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'github-tags',
              depName: 'cde/bar',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      describe('local> presets', () => {
        beforeEach(() => {
          GlobalConfig.reset();
        });

        it.each`
          platform     | datasource
          ${'github'}  | ${'github-tags'}
          ${'gitlab'}  | ${'gitlab-tags'}
          ${'gitea'}   | ${'gitea-tags'}
          ${'forgejo'} | ${'forgejo-tags'}
        `(
          'derives $datasource for local> presets on $platform',
          ({
            platform,
            datasource,
          }: {
            platform: string;
            datasource: string;
          }) => {
            GlobalConfig.set({ platform });

            expect(
              extractPackageFile(
                codeBlock`
                {
                  "extends": [
                    "local>project-blue/components/renovate//src/renovate.json5#0.10.6",
                    "local>abc/foo#1.2.3",
                    "local>abc/bar:xyz#1.2.3",
                    "local>cde/bar:xyz/sub#1.2.3"
                  ]
                }
              `,
                'renovate.json',
              ),
            ).toEqual({
              deps: [
                {
                  datasource,
                  depName: 'project-blue/components/renovate',
                  currentValue: '0.10.6',
                },
                {
                  datasource,
                  depName: 'abc/foo',
                  currentValue: '1.2.3',
                },
                {
                  datasource,
                  depName: 'abc/bar',
                  currentValue: '1.2.3',
                },
                {
                  datasource,
                  depName: 'cde/bar',
                  currentValue: '1.2.3',
                },
              ],
            });
          },
        );

        it('provides unspecified-version for unversioned local> presets on a supported platform', () => {
          GlobalConfig.set({ platform: 'github' });

          expect(
            extractPackageFile(
              codeBlock`
              {
                "extends": [
                  "local>renovate/presets",
                  "local>renovate/presets//path/xyz",
                  "local>renovate/presets:sub"
                ]
              }
            `,
              'renovate.json',
            ),
          ).toEqual({
            deps: [
              {
                depName: 'renovate/presets',
                skipReason: 'unspecified-version',
              },
              {
                depName: 'renovate/presets',
                skipReason: 'unspecified-version',
              },
              {
                depName: 'renovate/presets',
                skipReason: 'unspecified-version',
              },
            ],
          });
        });

        it('provides unsupported-datasource for local> presets on an unsupported platform', () => {
          GlobalConfig.set({ platform: 'bitbucket' });

          expect(
            extractPackageFile(
              codeBlock`
              {
                "extends": [
                  "local>renovate/presets",
                  "local>renovate/presets2#1.2.3"
                ]
              }
            `,
              'renovate.json',
            ),
          ).toEqual({
            deps: [
              {
                depName: 'renovate/presets',
                skipReason: 'unsupported-datasource',
              },
              {
                depName: 'renovate/presets2',
                skipReason: 'unsupported-datasource',
              },
            ],
          });
        });
      });

      it('extracts from a config file with GitLab hosted presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "gitlab>abc/foo#1.2.3",
                "gitlab>abc/bar:xyz#1.2.3",
                "gitlab>cde/foo//path/xyz#1.2.3",
                "gitlab>cde/bar:xyz/sub#1.2.3"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'gitlab-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitlab-tags',
              depName: 'abc/bar',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitlab-tags',
              depName: 'cde/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitlab-tags',
              depName: 'cde/bar',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      it('extracts from a config file with Gitea hosted presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "gitea>abc/foo#1.2.3",
                "gitea>abc/bar:xyz#1.2.3",
                "gitea>cde/foo//path/xyz#1.2.3",
                "gitea>cde/bar:xyz/sub#1.2.3"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'gitea-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitea-tags',
              depName: 'abc/bar',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitea-tags',
              depName: 'cde/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'gitea-tags',
              depName: 'cde/bar',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      it('extracts from a config file with Forgejo hosted presets', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "extends": [
                "forgejo>abc/foo#1.2.3",
                "forgejo>abc/bar:xyz#1.2.3",
                "forgejo>cde/foo//path/xyz#1.2.3",
                "forgejo>cde/bar:xyz/sub#1.2.3"
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'forgejo-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'forgejo-tags',
              depName: 'abc/bar',
              currentValue: '1.2.3',
            },
            {
              datasource: 'forgejo-tags',
              depName: 'cde/foo',
              currentValue: '1.2.3',
            },
            {
              datasource: 'forgejo-tags',
              depName: 'cde/bar',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      it('supports JSON5', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              // comments are permitted
              "extends": [
                "github>abc/foo#1.2.3",
              ],
            }
          `,
            'renovate.json5',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-tags',
              depName: 'abc/foo',
              currentValue: '1.2.3',
            },
          ],
        });
      });

      describe('the internal supportedPresetSources map stays in sync with supported presets', () => {
        const repoHostedSources = Object.entries(presetSources)
          .filter(
            ([source, { repoHosted }]) =>
              repoHosted &&
              // but `local` uses the existing platform, so doesn't get its own `-tags` datasource lookup
              source !== 'local',
          )
          .map(([source]) => source);

        it.each(repoHostedSources)(
          'extracts a pinned "%s>" preset reference',
          (source) => {
            expect(
              extractPackageFile(
                codeBlock`
                {
                  "extends": ["${source}>abc/foo#1.2.3"]
                }
              `,
                'renovate.json',
              ),
            ).toEqual({
              deps: [
                {
                  datasource: `${source}-tags`,
                  depName: 'abc/foo',
                  currentValue: '1.2.3',
                },
              ],
            });
          },
        );
      });
    });

    describe('constraints', () => {
      it('returns null for a config file without constraints', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "draftPR": true
            }
          `,
            'renovate.json',
          ),
        ).toBeNull();
      });

      it('returns null for a config file has an empty constraints', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {}
            }
          `,
            'renovate.json',
          ),
        ).toBeNull();
      });

      it('extracts known `ToolName`s with explicit versions', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "bazelisk": "1.2.3",
                "maven": "4.0.0"
              }
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'bazelisk',
              packageName: 'bazelbuild/bazelisk',
              versioning: 'semver',
              currentValue: '1.2.3',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
            {
              datasource: 'github-releases',
              depName: 'maven',
              packageName: 'containerbase/maven-prebuild',
              versioning: 'maven',
              currentValue: '4.0.0',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
          ],
        });
      });

      it('extracts known `ToolName`s with ranges versions', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "bazelisk": ">= 1.2.3",
                "maven": "< 4.0.0"
              }
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'bazelisk',
              packageName: 'bazelbuild/bazelisk',
              versioning: 'semver',
              currentValue: '>= 1.2.3',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
            {
              datasource: 'github-releases',
              depName: 'maven',
              packageName: 'containerbase/maven-prebuild',
              versioning: 'maven',
              currentValue: '< 4.0.0',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
          ],
        });
      });

      it('extracts `ToolName`s from packageRules', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "golang": "1.20.5"
              },
              "packageRules": [
                {
                  "matchFileNames": ["go.mod"],
                  "constraints": {
                    "golang": "1.26.0",
                    "gomodMod": "1.2.0"
                  }
                }
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'golang',
              packageName: 'containerbase/golang-prebuild',
              versioning: 'npm',
              currentValue: '1.20.5',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
            {
              datasource: 'github-releases',
              depName: 'golang',
              packageName: 'containerbase/golang-prebuild',
              versioning: 'npm',
              currentValue: '1.26.0',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
            {
              depName: 'gomodMod',
              skipReason: 'unsupported',
              currentValue: '1.2.0',
              depType: 'constraint',
              commitMessageTopic: '{{{depName}}} constraint',
            },
          ],
        });
      });

      // `constraints` can be configured in any of the `sharedScopes`, but we currently only extract the top-level and `packageRules` constraints
      it.each`
        scope                    | config
        ${'a manager'}           | ${{ gomod: { constraints: { golang: '1.25' } } }}
        ${'an update type'}      | ${{ major: { constraints: { golang: '1.25' } } }}
        ${'vulnerabilityAlerts'} | ${{ vulnerabilityAlerts: { constraints: { golang: '1.25' } } }}
        ${'group'}               | ${{ group: { constraints: { golang: '1.25' } } }}
      `(
        'does not extract `constraints` from $scope',
        ({ config }: { config: Record<string, unknown> }) => {
          const content = JSON.stringify({
            constraints: { node: '22' },
            ...config,
          });
          expect(
            extractPackageFile(content, 'renovate.json')?.deps.map(
              ({ depName, currentValue }) => ({ depName, currentValue }),
            ),
          ).toEqual([{ depName: 'node', currentValue: '22' }]);
        },
      );

      it('handles no `constraints` in packageRules', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "golang": "1.20.5"
              },
              "packageRules": [
                {}
              ]
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'golang',
              packageName: 'containerbase/golang-prebuild',
              versioning: 'npm',
              currentValue: '1.20.5',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
          ],
        });
      });

      it('sets skipReason=unsupported for a constraint that is not a tool', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "gomodMod": "1.2.0"
              }
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              depName: 'gomodMod',
              skipReason: 'unsupported',
              currentValue: '1.2.0',
              depType: 'constraint',
              commitMessageTopic: '{{{depName}}} constraint',
            },
          ],
        });
      });

      it('extracts known `ToolName`s with ranges versions', () => {
        expect(
          extractPackageFile(
            codeBlock`
            {
              "constraints": {
                "bazelisk": ">= 1.2.3",
                "maven": "< 4.0.0"
              }
            }
          `,
            'renovate.json',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'bazelisk',
              packageName: 'bazelbuild/bazelisk',
              versioning: 'semver',
              currentValue: '>= 1.2.3',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
            {
              datasource: 'github-releases',
              depName: 'maven',
              packageName: 'containerbase/maven-prebuild',
              versioning: 'maven',
              currentValue: '< 4.0.0',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
          ],
        });
      });

      it('supports JSON5', () => {
        expect(
          extractPackageFile(
            codeBlock`
                    {
                      // comments are permitted
                      "constraints": {
                        // and no quotes around keys
                        gleam: "3.4.5", // and trailing comma
                      }
                    }
                  `,
            'renovate.json5',
          ),
        ).toEqual({
          deps: [
            {
              datasource: 'github-releases',
              depName: 'gleam',
              packageName: 'gleam-lang/gleam',
              versioning: 'semver',
              currentValue: '3.4.5',
              depType: 'tool-constraint',
              commitMessageTopic: '{{{depName}}} tool constraint',
            },
          ],
        });
      });
    });

    it('extracts all types of configuration', () => {
      expect(
        extractPackageFile(
          codeBlock`
            {
              "extends": [
                "github>abc/foo#1.2.3",
                "github>abc/bar:xyz#1.2.3",
                "github>cde/foo//path/xyz#1.2.3",
                "github>cde/bar:xyz/sub#1.2.3"
              ],
              "constraints": {
                "bazelisk": ">= 1.2.3",
                "maven": "< 4.0.0"
              }
            }
          `,
          'renovate.json',
        ),
      ).toEqual({
        deps: [
          {
            datasource: 'github-tags',
            depName: 'abc/foo',
            currentValue: '1.2.3',
          },
          {
            datasource: 'github-tags',
            depName: 'abc/bar',
            currentValue: '1.2.3',
          },
          {
            datasource: 'github-tags',
            depName: 'cde/foo',
            currentValue: '1.2.3',
          },
          {
            datasource: 'github-tags',
            depName: 'cde/bar',
            currentValue: '1.2.3',
          },

          {
            datasource: 'github-releases',
            depName: 'bazelisk',
            packageName: 'bazelbuild/bazelisk',
            versioning: 'semver',
            currentValue: '>= 1.2.3',
            depType: 'tool-constraint',
            commitMessageTopic: '{{{depName}}} tool constraint',
          },
          {
            datasource: 'github-releases',
            depName: 'maven',
            packageName: 'containerbase/maven-prebuild',
            versioning: 'maven',
            currentValue: '< 4.0.0',
            depType: 'tool-constraint',
            commitMessageTopic: '{{{depName}}} tool constraint',
          },
        ],
      });
    });
  });
});
