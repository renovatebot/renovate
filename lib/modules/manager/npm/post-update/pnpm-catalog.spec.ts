import { codeBlock } from 'common-tags';
import upath from 'upath';
import { fs, partial } from '~test/util.ts';
import type { PostUpdateConfig, Upgrade } from '../../types.ts';
import type { NpmManagerData } from '../types.ts';
import { renamePnpmCatalogReferences } from './pnpm-catalog.ts';
import type { AdditionalPackageFiles } from './types.ts';

vi.mock('../../../../util/fs/index.ts');

const pnpmLockFile = 'pnpm-lock.yaml';

const rootPackageJson = codeBlock`
  {
    "name": "root",
    "devDependencies": {
      "@tsconfig/node24": "catalog:",
      "is-number": "catalog:"
    }
  }
`;

const appPackageJson = codeBlock`
  {
    "name": "app",
    "dependencies": {
      "@tsconfig/node24": "catalog:default"
    },
    "peerDependencies": {
      "@tsconfig/node24": "catalog:"
    }
  }
`;

const toolsPackageJson = codeBlock`
  {
    "name": "tools",
    "devDependencies": {
      "@tsconfig/node24": "catalog:tools",
      "eslint-plugin-vitest": "catalog:tools"
    }
  }
`;

const otherWorkspacePackageJson = codeBlock`
  {
    "name": "other",
    "devDependencies": {
      "@tsconfig/node24": "catalog:"
    }
  }
`;

const files: Record<string, string> = {
  'package.json': rootPackageJson,
  'packages/app/package.json': appPackageJson,
  'packages/tools/package.json': toolsPackageJson,
  'other/package.json': otherWorkspacePackageJson,
  'other/pnpm-workspace.yaml': codeBlock`
    catalog:
      '@tsconfig/node24': 24.0.0
  `,
};

const packageFiles: AdditionalPackageFiles = {
  npm: [
    {
      packageFile: 'pnpm-workspace.yaml',
      managerData: { pnpmLockFile },
      deps: [
        { depName: '@tsconfig/node24', depType: 'pnpm.catalog.default' },
        { depName: '@tsconfig/node24', depType: 'pnpm.catalog.tools' },
      ],
    },
    {
      packageFile: 'package.json',
      managerData: { pnpmLockFile },
      deps: [
        {
          depName: '@tsconfig/node24',
          depType: 'devDependencies',
          currentValue: 'catalog:',
        },
        {
          depName: 'is-number',
          depType: 'devDependencies',
          currentValue: 'catalog:',
        },
      ],
    },
    {
      packageFile: 'packages/app/package.json',
      managerData: { pnpmLockFile },
      deps: [
        {
          depName: '@tsconfig/node24',
          depType: 'dependencies',
          currentValue: 'catalog:default',
        },
        {
          depName: '@tsconfig/node24',
          depType: 'peerDependencies',
          currentValue: 'catalog:',
        },
      ],
    },
    {
      packageFile: 'packages/tools/package.json',
      managerData: { pnpmLockFile },
      deps: [
        {
          depName: '@tsconfig/node24',
          depType: 'devDependencies',
          currentValue: 'catalog:tools',
        },
        {
          depName: 'eslint-plugin-vitest',
          depType: 'devDependencies',
          currentValue: 'catalog:tools',
        },
      ],
    },
    {
      packageFile: 'other/package.json',
      managerData: { pnpmLockFile: 'other/pnpm-lock.yaml' },
      deps: [
        {
          depName: '@tsconfig/node24',
          depType: 'devDependencies',
          currentValue: 'catalog:',
        },
      ],
    },
    { packageFile: 'no-deps/package.json', managerData: { pnpmLockFile } },
  ],
};

function catalogReplacement(
  depType: string,
  overrides: Partial<Upgrade<NpmManagerData>> = {},
): Upgrade<NpmManagerData> {
  return {
    depType,
    depName: '@tsconfig/node24',
    newName: '@tsconfig/node26',
    newValue: '26.0.0',
    updateType: 'replacement',
    packageFile: 'pnpm-workspace.yaml',
    managerData: { pnpmLockFile },
    ...overrides,
  };
}

const fooReplacement = catalogReplacement('pnpm.catalog.default', {
  depName: 'foo',
  newName: 'bar',
});

function getConfig(
  upgrades: Upgrade<NpmManagerData>[],
  workspaceFile?: string,
): PostUpdateConfig<NpmManagerData> {
  const catalogs: Record<string, Record<string, string>> = {};
  for (const { depType, depName, newName, newValue } of upgrades) {
    const catalog = (catalogs[depType?.split('.').at(-1) ?? ''] ??= {});
    catalog[newName ?? depName!] = newValue!;
  }
  return partial<PostUpdateConfig<NpmManagerData>>({
    upgrades,
    updatedPackageFiles: [
      {
        type: 'addition',
        path: 'pnpm-workspace.yaml',
        contents: workspaceFile ?? JSON.stringify({ catalogs }),
      },
    ],
  });
}

describe('modules/manager/npm/post-update/pnpm-catalog', () => {
  beforeEach(() => {
    fs.readLocalFile.mockImplementation((fileName: string): Promise<any> =>
      Promise.resolve(files[fileName] ?? null),
    );
    fs.getParentDir.mockImplementation((fileName) => upath.parse(fileName).dir);
    fs.getSiblingFileName.mockImplementation((fileName, siblingName) =>
      upath.join(upath.dirname(fileName), siblingName),
    );
  });

  describe('renamePnpmCatalogReferences()', () => {
    it('renames the references of the default catalog', async () => {
      const res = await renamePnpmCatalogReferences(
        getConfig([catalogReplacement('pnpm.catalog.default')]),
        packageFiles,
      );

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'package.json',
          contents: codeBlock`
            {
              "name": "root",
              "devDependencies": {
                "@tsconfig/node26": "catalog:",
                "is-number": "catalog:"
              }
            }
          `,
        },
        {
          type: 'addition',
          path: 'packages/app/package.json',
          contents: codeBlock`
            {
              "name": "app",
              "dependencies": {
                "@tsconfig/node26": "catalog:default"
              },
              "peerDependencies": {
                "@tsconfig/node26": "catalog:"
              }
            }
          `,
        },
      ]);
      expect(fs.writeLocalFile).not.toHaveBeenCalled();
    });

    it('keeps other changes of a package.json updated in the same branch', async () => {
      const config = getConfig([catalogReplacement('pnpm.catalog.default')]);
      config.updatedPackageFiles!.push(
        {
          type: 'addition',
          path: 'package.json',
          contents: rootPackageJson.replace('"root"', '"renamed-root"'),
        },
        { type: 'deletion', path: 'packages/app/package.json' },
      );

      const res = await renamePnpmCatalogReferences(config, packageFiles);

      expect(res[0]).toEqual({
        type: 'addition',
        path: 'package.json',
        contents: codeBlock`
          {
            "name": "renamed-root",
            "devDependencies": {
              "@tsconfig/node26": "catalog:",
              "is-number": "catalog:"
            }
          }
        `,
      });
      expect(fs.readLocalFile).not.toHaveBeenCalledWith('package.json', 'utf8');
    });

    it('prefers the artifact content of a package.json updated in the same branch', async () => {
      const config = getConfig([catalogReplacement('pnpm.catalog.default')]);
      const updatedContent = codeBlock`
        {
          "packageManager": "pnpm@10.20.0",
          "devDependencies": {
            "@tsconfig/node24": "catalog:"
          }
        }
      `;
      config.updatedPackageFiles!.push({
        type: 'addition',
        path: 'package.json',
        contents: updatedContent,
      });
      config.updatedArtifacts = [
        {
          type: 'addition',
          path: 'package.json',
          contents: updatedContent.replace('10.20.0', '10.20.0+sha512.abc'),
        },
        { type: 'deletion', path: 'packages/app/package.json' },
      ];

      const res = await renamePnpmCatalogReferences(config, packageFiles);

      expect(res[0]).toEqual({
        type: 'addition',
        path: 'package.json',
        contents: codeBlock`
          {
            "packageManager": "pnpm@10.20.0+sha512.abc",
            "devDependencies": {
              "@tsconfig/node26": "catalog:"
            }
          }
        `,
      });
    });

    it.each`
      description                                                        | getLockFile
      ${'without a lock file'}                                           | ${() => undefined}
      ${'with a lock file per package (sharedWorkspaceLockfile: false)'} | ${(packageFile: string) => packageFile.replace('package.json', 'pnpm-lock.yaml')}
    `(
      'renames the references of a workspace $description',
      async ({ getLockFile }) => {
        const res = await renamePnpmCatalogReferences(
          getConfig([
            catalogReplacement('pnpm.catalog.default', {
              managerData: { pnpmLockFile: undefined },
            }),
          ]),
          {
            npm: packageFiles.npm!.map((file) => ({
              ...file,
              managerData: {
                pnpmLockFile: file.packageFile!.endsWith('package.json')
                  ? getLockFile(file.packageFile)
                  : undefined,
              },
            })),
          },
        );

        expect(res.map(({ path }) => path)).toEqual([
          'package.json',
          'packages/app/package.json',
        ]);
      },
    );

    it('renames the overrides in the pnpm-workspace.yaml', async () => {
      const config = getConfig([fooReplacement]);
      config.updatedPackageFiles = [
        {
          type: 'addition',
          path: 'pnpm-workspace.yaml',
          contents: codeBlock`
            catalog:
              bar: 2.0.0

            overrides:
              foo: 'catalog:' # comment
              foo@>=1: catalog:default
              'foo@2 ': 'catalog:'
              foo@<2.0.0-foo.1: 'catalog:'
              parent>foo: 'catalog:'
              foo>child: 'catalog:'
              foo@1>child: 'catalog:'
              food: 'catalog:'
          `,
        },
      ];

      const res = await renamePnpmCatalogReferences(config, {
        npm: [{ packageFile: 'pnpm-workspace.yaml' }],
      });

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'pnpm-workspace.yaml',
          contents: codeBlock`
            catalog:
              bar: 2.0.0

            overrides:
              bar: 'catalog:' # comment
              bar@>=1: catalog:default
              'bar@2': 'catalog:'
              bar@<2.0.0-foo.1: 'catalog:'
              parent>bar: 'catalog:'
              foo>child: 'catalog:'
              foo@1>child: 'catalog:'
              food: 'catalog:'
          `,
        },
      ]);
    });

    it.each`
      description                           | overrides                                                  | expected
      ${'renames aliased overrides'}        | ${'x: &x\n  foo: "catalog:"\noverrides: *x\n'}             | ${'x: &x\n  bar: "catalog:"\noverrides: *x\n'}
      ${'keeps an anchor of a removed key'} | ${'overrides:\n  foo: &x "catalog:"\n  bar: "catalog:"\n'} | ${null}
    `(
      '$description in the pnpm-workspace.yaml',
      async ({ overrides, expected }) => {
        const catalog = 'catalog:\n  bar: 2.0.0\n';

        const res = await renamePnpmCatalogReferences(
          getConfig([fooReplacement], `${catalog}${overrides}`),
          { npm: [{ packageFile: 'pnpm-workspace.yaml' }] },
        );

        expect(res.map(({ contents }) => contents)).toEqual(
          expected ? [`${catalog}${expected}`] : [],
        );
      },
    );

    it('renames the overrides in a package.json', async () => {
      fs.readLocalFile.mockResolvedValue(codeBlock`
        {
          "resolutions": {
            "foo": "catalog:",
            "foo@1": "catalog:",
            "parent>foo": "catalog:",
            "**/foo": "catalog:"
          },
          "pnpm": {
            "overrides": {
              "foo": "catalog:",
              "parent>foo": "catalog:",
              "foo@1>child": "catalog:"
            }
          }
        }
      `);

      const res = await renamePnpmCatalogReferences(
        getConfig([fooReplacement]),
        { npm: [{ packageFile: 'package.json' }] },
      );

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'package.json',
          contents: codeBlock`
            {
              "resolutions": {
                "bar": "catalog:",
                "bar@1": "catalog:",
                "parent>bar": "catalog:",
                "**/foo": "catalog:"
              },
              "pnpm": {
                "overrides": {
                  "bar": "catalog:",
                  "parent>bar": "catalog:",
                  "foo@1>child": "catalog:"
                }
              }
            }
          `,
        },
      ]);
    });

    it('keeps entries of the same package which do not reference the catalog', async () => {
      fs.readLocalFile.mockResolvedValue(
        '{"resolutions":{"foo":"1.0.0"},"dependencies":{"foo":"catalog:"}}',
      );

      const res = await renamePnpmCatalogReferences(
        getConfig([fooReplacement]),
        { npm: [{ packageFile: 'package.json' }] },
      );

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'package.json',
          contents:
            '{"resolutions":{"foo":"1.0.0"},"dependencies":{"bar":"catalog:"}}',
        },
      ]);
    });

    it.each`
      description                                                    | content                                                             | expected
      ${'removes a reference if the new name exists in the section'} | ${'{"dependencies":{"bar":"1.0.0","foo":"catalog:"}}'}              | ${'{"dependencies":{"bar":"1.0.0"}}'}
      ${'renames an escaped name'}                                   | ${String.raw`{"dependencies":{"a":"1.0.0","f\u006fo":"catalog:"}}`} | ${'{"dependencies":{"a":"1.0.0","bar":"catalog:"}}'}
      ${'renames a reference with whitespace'}                       | ${'{"dependencies":{"foo":"catalog: "}}'}                           | ${'{"dependencies":{"bar":"catalog: "}}'}
      ${'renames a named default catalog with whitespace'}           | ${'{"dependencies":{"foo":"catalog: default"}}'}                    | ${'{"dependencies":{"bar":"catalog: default"}}'}
    `('$description', async ({ content, expected }) => {
      fs.readLocalFile.mockResolvedValue(content);

      const res = await renamePnpmCatalogReferences(
        getConfig([fooReplacement]),
        { npm: [{ packageFile: 'package.json' }] },
      );

      expect(res).toHaveLength(1);
      expect(JSON.parse(res[0].contents)).toEqual(JSON.parse(expected));
    });

    it('keeps a yarn catalogs file', async () => {
      fs.readLocalFile.mockResolvedValue('catalog:\n  foo: 1.0.0\n');

      const res = await renamePnpmCatalogReferences(
        getConfig([fooReplacement]),
        { npm: [{ packageFile: '.yarnrc.yml' }] },
      );

      expect(res).toEqual([]);
    });

    describe('overrides which reference a direct dependency', () => {
      const workspaceOverrides = codeBlock`
        overrides:
          foo: $foo
          parent>foo: $foo # comment
          foo@1: $other
          baz: $foo
          qux: $other
          plain: $plain
      `;

      async function getRenamedContents(
        rootPackageJson: string,
        workspaceFile = workspaceOverrides,
      ): Promise<Record<string, string>> {
        const catalog = 'catalog:\n  bar: 2.0.0\n';
        const config = getConfig(
          [fooReplacement],
          `${catalog}${workspaceFile}`,
        );
        fs.readLocalFile.mockResolvedValue(rootPackageJson);
        const res = await renamePnpmCatalogReferences(config, {
          npm: [
            { packageFile: 'package.json' },
            { packageFile: 'pnpm-workspace.yaml' },
          ],
        });
        return Object.fromEntries(
          res.map(({ path, contents }) => [
            path,
            contents.replace(catalog, ''),
          ]),
        );
      }

      it('follows the root dependencies in the pnpm-workspace.yaml', async () => {
        const res = await getRenamedContents(
          '{"dependencies":{"foo":"catalog:","other":"catalog:","plain":"1.0.0"}}',
        );

        expect(res).toEqual({
          'package.json':
            '{"dependencies":{"bar":"catalog:","other":"catalog:","plain":"1.0.0"}}',
          'pnpm-workspace.yaml': codeBlock`
            overrides:
              bar: $bar
              parent>bar: $bar # comment
              bar@1: $other
              baz: $bar
              qux: $other
              plain: $plain
          `,
        });
      });

      it.each`
        description                       | rootPackageJson
        ${'has a version'}                | ${'{"dependencies":{"foo":"1.0.0"}}'}
        ${'references another catalog'}   | ${'{"dependencies":{"foo":"catalog:tools"}}'}
        ${'is overruled by a dependency'} | ${'{"dependencies":{"foo":"1.0.0"},"peerDependencies":{"foo":"catalog:"}}'}
        ${'does not exist'}               | ${'{"name":"root"}'}
      `(
        'keeps them if the root dependency $description',
        async ({ rootPackageJson }) => {
          const res = await getRenamedContents(rootPackageJson);

          expect(res).not.toHaveProperty(['pnpm-workspace.yaml']);
        },
      );

      it('replaces an alias', async () => {
        const res = await getRenamedContents(
          '{"dependencies":{"foo":"catalog:"}}',
          'x: &x $foo\noverrides:\n  baz: *x\n',
        );

        expect(res).toEqual({
          'package.json': '{"dependencies":{"bar":"catalog:"}}',
          'pnpm-workspace.yaml': 'x: &x $foo\noverrides:\n  baz: $bar\n',
        });
      });

      it('follows the dependencies of the same package.json', async () => {
        const res = await getRenamedContents(
          codeBlock`
            {
              "devDependencies": { "foo": "1.0.0", "note": "$foo" },
              "dependencies": { "foo": "catalog:" },
              "resolutions": { "foo": "$foo", "baz": "$foo" },
              "pnpm": {
                "overrides": { "parent>foo": "$foo", "baz": "$foo", "x": {} }
              }
            }
          `,
          'overrides: {}',
        );

        expect(res).toEqual({
          'package.json': codeBlock`
            {
              "devDependencies": { "foo": "1.0.0", "note": "$foo" },
              "dependencies": { "bar": "catalog:" },
              "resolutions": { "bar": "$bar", "baz": "$bar" },
              "pnpm": {
                "overrides": { "parent>bar": "$bar", "baz": "$bar", "x": {} }
              }
            }
          `,
        });
      });
    });

    it('merges the references if two entries get the same new name', async () => {
      const config = getConfig([
        fooReplacement,
        { ...fooReplacement, depName: 'baz' },
      ]);
      config.updatedPackageFiles = [
        {
          type: 'addition',
          path: 'pnpm-workspace.yaml',
          contents: codeBlock`
            catalog:
              bar: 2.0.0
            overrides:
              baz: 'catalog:'
              foo: 'catalog:'
          `,
        },
      ];
      fs.readLocalFile.mockResolvedValue(
        '{"dependencies":{"baz":"catalog:","foo":"catalog:"}}',
      );

      const res = await renamePnpmCatalogReferences(config, {
        npm: [
          { packageFile: 'pnpm-workspace.yaml' },
          { packageFile: 'package.json' },
        ],
      });

      expect(res.map(({ contents }) => contents)).toEqual([
        codeBlock`
          catalog:
            bar: 2.0.0
          overrides:
            bar: 'catalog:'
        `,
        '{"dependencies":{"bar":"catalog:"}}',
      ]);
    });

    describe('with a nested pnpm-workspace.yaml', () => {
      it.each`
        description                           | nestedWorkspaceFile                        | nestedPaths
        ${'without catalogs'}                 | ${'onlyBuiltDependencies: []'}             | ${['other/package.json']}
        ${'without content'}                  | ${null}                                    | ${['other/package.json']}
        ${'which cannot be parsed'}           | ${'catalog: ['}                            | ${['other/package.json']}
        ${'with an entry in another catalog'} | ${'catalogs: { tools: { foo: 1.0.0 } }'}   | ${['other/package.json']}
        ${'with the same entry'}              | ${'catalog: { foo: 1.0.0 }'}               | ${[]}
        ${'with the same named entry'}        | ${'catalogs: { default: { foo: 1.0.0 } }'} | ${[]}
      `(
        'resolves the references $description',
        async ({ nestedWorkspaceFile, nestedPaths }) => {
          fs.readLocalFile.mockImplementation((fileName): Promise<any> =>
            Promise.resolve(
              fileName === 'other/pnpm-workspace.yaml'
                ? nestedWorkspaceFile
                : '{"dependencies":{"foo":"catalog:"}}',
            ),
          );

          const res = await renamePnpmCatalogReferences(
            getConfig([fooReplacement]),
            {
              npm: [
                { packageFile: 'other/package.json' },
                { packageFile: 'other/pnpm-workspace.yaml' },
              ],
            },
          );

          expect(res.map(({ path }) => path)).toEqual(nestedPaths);
        },
      );

      it.each`
        description                       | fileName                | content
        ${'a nested yarn workspace'}      | ${'other/.yarnrc.yml'}  | ${'catalog: { foo: 1.0.0 }'}
        ${'a nested bun workspace'}       | ${'other/package.json'} | ${'{"workspaces":{"packages":["app"],"catalog":{"foo":"1.0.0"}}}'}
        ${'a bun workspace next to pnpm'} | ${'package.json'}       | ${'{"workspaces":{"catalog":{"foo":"1.0.0"}},"dependencies":{"foo":"catalog:"}}'}
      `(
        'keeps the references of $description',
        async ({ fileName, content }) => {
          fs.readLocalFile.mockImplementation((path): Promise<any> =>
            Promise.resolve(
              {
                [fileName]: content,
                'other/app/package.json': '{"dependencies":{"foo":"catalog:"}}',
              }[path] ?? null,
            ),
          );

          const res = await renamePnpmCatalogReferences(
            getConfig(
              [fooReplacement],
              'catalog:\n  bar: 2.0.0\noverrides:\n  baz: $foo\n',
            ),
            {
              npm: [
                { packageFile: 'pnpm-workspace.yaml' },
                { packageFile: 'package.json' },
                { packageFile: 'other/app/package.json' },
              ],
            },
          );

          expect(res).toEqual([]);
        },
      );

      it('keeps the references outside of the directory of the workspace', async () => {
        const workspaceFile = 'other/pnpm-workspace.yaml';
        const config = getConfig([
          { ...fooReplacement, packageFile: workspaceFile },
        ]);
        config.updatedPackageFiles = [
          {
            type: 'addition',
            path: workspaceFile,
            contents: 'catalog:\n  bar: 2.0.0\n',
          },
        ];
        fs.readLocalFile.mockResolvedValue(
          '{"dependencies":{"foo":"catalog:"}}',
        );

        const res = await renamePnpmCatalogReferences(config, {
          npm: [{ packageFile: 'package.json' }],
        });

        expect(res).toEqual([]);
      });

      it('uses the new name of the closest renamed entry', async () => {
        const nestedFile = 'other/pnpm-workspace.yaml';
        const config = getConfig([
          fooReplacement,
          { ...fooReplacement, packageFile: nestedFile, newName: 'nested-bar' },
        ]);
        config.updatedPackageFiles!.push({
          type: 'addition',
          path: nestedFile,
          contents: 'catalog:\n  nested-bar: 2.0.0\n',
        });
        fs.readLocalFile.mockResolvedValue(
          '{"dependencies":{"foo":"catalog:"}}',
        );

        const res = await renamePnpmCatalogReferences(config, {
          npm: [{ packageFile: 'other/package.json' }],
        });

        expect(res.map(({ contents }) => contents)).toEqual([
          '{"dependencies":{"nested-bar":"catalog:"}}',
        ]);
      });
    });

    it('renames the references of a named catalog', async () => {
      const res = await renamePnpmCatalogReferences(
        getConfig([catalogReplacement('pnpm.catalog.tools')]),
        packageFiles,
      );

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'packages/tools/package.json',
          contents: codeBlock`
            {
              "name": "tools",
              "devDependencies": {
                "@tsconfig/node26": "catalog:tools",
                "eslint-plugin-vitest": "catalog:tools"
              }
            }
          `,
        },
      ]);
    });

    it('renames the references of several catalog entries at once', async () => {
      const res = await renamePnpmCatalogReferences(
        getConfig([
          catalogReplacement('pnpm.catalog.tools'),
          catalogReplacement('pnpm.catalog.tools', {
            depName: 'eslint-plugin-vitest',
            newName: '@vitest/eslint-plugin',
          }),
        ]),
        packageFiles,
      );

      expect(res).toEqual([
        {
          type: 'addition',
          path: 'packages/tools/package.json',
          contents: codeBlock`
            {
              "name": "tools",
              "devDependencies": {
                "@tsconfig/node26": "catalog:tools",
                "@vitest/eslint-plugin": "catalog:tools"
              }
            }
          `,
        },
      ]);
    });

    it.each`
      description                                | upgrade
      ${'a version update of a catalog entry'}   | ${catalogReplacement('pnpm.catalog.default', { newName: undefined, updateType: 'major' })}
      ${'a replacement keeping the name'}        | ${catalogReplacement('pnpm.catalog.default', { newName: '@tsconfig/node24' })}
      ${'a replacement of a package.json dep'}   | ${catalogReplacement('devDependencies', { packageFile: 'package.json' })}
      ${'a catalog entry which was not updated'} | ${catalogReplacement('pnpm.catalog.default', { packageFile: 'other/pnpm-workspace.yaml' })}
      ${'a catalog entry without package file'}  | ${catalogReplacement('pnpm.catalog.default', { packageFile: undefined })}
      ${'a catalog entry without depName'}       | ${catalogReplacement('pnpm.catalog.default', { depName: undefined })}
      ${'an upgrade without depType'}            | ${{ depName: 'foo', newName: 'bar' }}
    `('does nothing for $description', async ({ upgrade }) => {
      const res = await renamePnpmCatalogReferences(
        getConfig([upgrade]),
        packageFiles,
      );

      expect(res).toEqual([]);
    });

    it('keeps the references if an artifact restores the old catalog entry', async () => {
      const config = getConfig([catalogReplacement('pnpm.catalog.default')]);
      config.updatedArtifacts = [
        {
          type: 'addition',
          path: 'pnpm-workspace.yaml',
          contents: "catalog:\n  '@tsconfig/node24': 24.0.0\n",
        },
      ];

      const res = await renamePnpmCatalogReferences(config, packageFiles);

      expect(res).toEqual([]);
    });

    it('keeps the references if the old catalog entry gets an alias', async () => {
      const res = await renamePnpmCatalogReferences(
        getConfig(
          [
            catalogReplacement('pnpm.catalog.default', {
              replacementApproach: 'alias',
            }),
          ],
          "catalog:\n  '@tsconfig/node24': npm:@tsconfig/node26@26.0.0\n",
        ),
        packageFiles,
      );

      expect(res).toEqual([]);
    });

    it('does nothing without updated package files', async () => {
      const res = await renamePnpmCatalogReferences(
        partial<PostUpdateConfig<NpmManagerData>>({
          upgrades: [catalogReplacement('pnpm.catalog.default')],
        }),
        packageFiles,
      );

      expect(res).toEqual([]);
    });

    it('does nothing without npm package files', async () => {
      const res = await renamePnpmCatalogReferences(
        getConfig([catalogReplacement('pnpm.catalog.default')]),
        {},
      );

      expect(res).toEqual([]);
      expect(fs.readLocalFile).not.toHaveBeenCalled();
    });

    it('skips package files which cannot be read or updated', async () => {
      fs.readLocalFile.mockImplementation((fileName: string): Promise<any> =>
        Promise.resolve(
          fileName === 'packages/app/package.json' ? '{ "name": "app" }' : null,
        ),
      );

      const res = await renamePnpmCatalogReferences(
        getConfig([catalogReplacement('pnpm.catalog.default')]),
        packageFiles,
      );

      expect(res).toEqual([]);
    });
  });
});
