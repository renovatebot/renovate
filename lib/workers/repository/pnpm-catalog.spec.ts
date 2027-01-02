import { codeBlock } from 'common-tags';
import fs from 'fs-extra';
import type { DirectoryResult } from 'tmp-promise';
import { dir } from 'tmp-promise';
import upath from 'upath';
import { git, partial } from '~test/util.ts';
import { getConfig } from '../../config/defaults.ts';
import { GlobalConfig } from '../../config/global.ts';
import { extractAllPackageFiles } from '../../modules/manager/npm/index.ts';
import type { LookupUpdate } from '../../modules/manager/types.ts';
import type { BranchConfig } from '../types.ts';
import type { PackageFilesResult } from './update/branch/get-updated.ts';
import { getUpdatedPackageFiles } from './update/branch/get-updated.ts';
import { flattenUpdates } from './updates/flatten.ts';

interface TestUpdate extends LookupUpdate {
  packageFile: string;
  depType: string;
  depName: string;
}

const fooToBar: TestUpdate = {
  packageFile: 'pnpm-workspace.yaml',
  depType: 'pnpm.catalog.default',
  depName: 'foo',
  updateType: 'replacement',
  newName: 'bar',
  newValue: '2.0.0',
};

describe('workers/repository/pnpm-catalog', () => {
  let tmpDir: DirectoryResult;

  beforeEach(async () => {
    tmpDir = await dir({ unsafeCleanup: true });
    GlobalConfig.set({ localDir: tmpDir.path });
  });

  afterEach(async () => {
    GlobalConfig.reset();
    await tmpDir.cleanup();
  });

  /** Runs the updates in one branch on a repository with the given files. */
  async function update(
    files: Record<string, string>,
    updates: TestUpdate[],
  ): Promise<PackageFilesResult> {
    for (const [path, contents] of Object.entries(files)) {
      await fs.outputFile(upath.join(tmpDir.path, path), contents);
    }
    git.getFile.mockImplementation((path) => Promise.resolve(files[path]));
    const npm = await extractAllPackageFiles({}, Object.keys(files));
    for (const { packageFile, deps } of npm) {
      for (const dep of deps) {
        dep.updates = updates.filter(
          (item) =>
            item.packageFile === packageFile &&
            item.depType === dep.depType &&
            item.depName === dep.depName,
        );
      }
    }
    const upgrades = await flattenUpdates(
      { ...getConfig(), semanticCommits: 'disabled' },
      { npm },
    );
    return getUpdatedPackageFiles(
      partial<BranchConfig>({
        manager: 'npm',
        branchName: 'renovate/foo-replacement',
        upgrades,
        packageFiles: { npm },
      }),
    );
  }

  function getContents({
    updatedPackageFiles,
  }: PackageFilesResult): Record<string, unknown> {
    return Object.fromEntries(
      updatedPackageFiles.map((file) => [
        file.path,
        file.type === 'addition' ? file.contents : null,
      ]),
    );
  }

  it('renames the references in the workspace', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml': codeBlock`
          packages:
            - packages/*
            - '!packages/excluded'
          catalog:
            foo: 1.0.0
          catalogs:
            old:
              foo: 0.1.0
          overrides:
            foo: &reference 'catalog:'
            parent>foo@1: *reference
            foo@0: catalog:old
        `,
        'package.json': codeBlock`
          {
            "dependencies": { "foo": "catalog:" },
            "engines": { "foo": "catalog:" }
          }
        `,
        // has its own settings, but is still a package of the root workspace
        'packages/a/pnpm-workspace.yaml': 'verifyDepsBeforeRun: false',
        'packages/a/package.json': codeBlock`
          {
            "devDependencies": { "foo": "catalog:default" },
            "optionalDependencies": { "foo": "catalog:" },
            "peerDependencies": { "foo": "catalog:" }
          }
        `,
        'packages/other-value/package.json': codeBlock`
          {
            "dependencies": { "foo": "1.0.0" },
            "devDependencies": { "foo": "catalog:old", "foo2": "catalog:" }
          }
        `,
        'packages/excluded/package.json':
          '{ "dependencies": { "foo": "catalog:" } }',
        'outside/package.json': '{ "dependencies": { "foo": "catalog:" } }',
      },
      [fooToBar],
    );

    expect(getContents(res)).toEqual({
      'pnpm-workspace.yaml': codeBlock`
        packages:
          - packages/*
          - '!packages/excluded'
        catalog:
          bar: 2.0.0
        catalogs:
          old:
            foo: 0.1.0
        overrides:
          bar: &reference 'catalog:'
          parent>bar@1: *reference
          foo@0: catalog:old
      `,
      'package.json': codeBlock`
        {
          "dependencies": { "bar": "catalog:" },
          "engines": { "foo": "catalog:" }
        }
      `,
      'packages/a/package.json': codeBlock`
        {
          "devDependencies": { "bar": "catalog:default" },
          "optionalDependencies": { "bar": "catalog:" },
          "peerDependencies": { "bar": "catalog:" }
        }
      `,
    });
  });

  it('renames the references of several entries in a workspace without packages', async () => {
    const res = await update(
      {
        'sub/pnpm-workspace.yaml': codeBlock`
          catalogs:
            tools:
              foo: 1.0.0
              '@scope/foo': 1.0.0
        `,
        'sub/package.json':
          '{ "dependencies": { "foo": "catalog:tools", "@scope/foo": "catalog:tools" } }',
        'sub/a/package.json': '{ "dependencies": { "foo": "catalog:tools" } }',
      },
      ['foo', '@scope/foo'].map((depName) => ({
        ...fooToBar,
        packageFile: 'sub/pnpm-workspace.yaml',
        depType: 'pnpm.catalog.tools',
        depName,
        newName: depName.replace('foo', 'bar'),
        // the entry gets its new name even if the version stays the same
        newValue: '1.0.0',
      })),
    );

    expect(getContents(res)).toEqual({
      'sub/pnpm-workspace.yaml': codeBlock`
        catalogs:
          tools:
            bar: 1.0.0
            '@scope/bar': 1.0.0
      `,
      'sub/package.json':
        '{ "dependencies": { "bar": "catalog:tools", "@scope/bar": "catalog:tools" } }',
    });
  });

  it('renames the overrides in a package.json', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml': 'catalog:\n  foo: 1.0.0\n',
        'package.json': codeBlock`
          {
            "dependencies": { "foo": "1.0.0" },
            "devDependencies": { "foo": "catalog:" },
            "resolutions": { "foo": "catalog:", "foo@1": "catalog:" },
            "pnpm": {
              "overrides": { "foo": "catalog:", "foo>foo@>=1 <2": "catalog:" }
            }
          }
        `,
      },
      [
        fooToBar,
        { ...fooToBar, packageFile: 'package.json', depType: 'dependencies' },
      ],
    );

    expect(getContents(res)['package.json']).toBe(codeBlock`
      {
        "dependencies": { "bar": "2.0.0" },
        "devDependencies": { "bar": "catalog:" },
        "resolutions": { "bar": "catalog:", "bar@1": "catalog:" },
        "pnpm": {
          "overrides": { "bar": "catalog:", "foo>bar@>=1 <2": "catalog:" }
        }
      }
    `);
  });

  it('keeps the entries which do not reference the catalog', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml': 'catalog:\n  foo: 1.0.0\n',
        'package.json': codeBlock`
          {
            "dependencies": { "foo": "catalog:" },
            "dependenciesMeta": { "foo@1.0.0": { "built": false } },
            "resolutions": { "foo": "npm:@fork/foo@1.0.0" },
            "pnpm": { "overrides": { "foo": "catalog:old", "foo@1": "1.0.1" } }
          }
        `,
      },
      [fooToBar],
    );

    expect(getContents(res)['package.json']).toBe(codeBlock`
      {
        "dependencies": { "bar": "catalog:" },
        "dependenciesMeta": { "foo@1.0.0": { "built": false } },
        "resolutions": { "foo": "npm:@fork/foo@1.0.0" },
        "pnpm": { "overrides": { "foo": "catalog:old", "foo@1": "1.0.1" } }
      }
    `);
  });

  it('keeps the hash of a packageManager updated in the same branch', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml': 'catalog:\n  foo: 1.0.0\n',
        'package.json':
          '{ "packageManager": "pnpm@10.0.0+sha512.aa", "dependencies": { "foo": "catalog:" } }',
      },
      [
        {
          ...fooToBar,
          packageFile: 'package.json',
          depType: 'packageManager',
          depName: 'pnpm',
          updateType: 'minor',
          newName: undefined,
          newValue: '10.1.0',
          newVersion: '10.1.0',
          newDigest: 'sha512-uw==',
        },
        fooToBar,
      ],
    );

    expect(res.updatedArtifacts).toEqual([
      {
        type: 'addition',
        path: 'package.json',
        contents:
          '{ "packageManager": "pnpm@10.1.0+sha512.bb", "dependencies": { "bar": "catalog:" } }',
      },
    ]);
  });

  it('skips the replacement if a package which references the entry has a dependency with the new name', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml':
          'packages:\n  - packages/*\ncatalog:\n  foo: 1.0.0\n',
        'package.json': '{ "dependencies": { "foo": "catalog:" } }',
        'packages/a/package.json':
          '{ "dependencies": { "foo": "catalog:" }, "devDependencies": { "bar": "1.0.0" } }',
      },
      [fooToBar],
    );

    expect(getContents(res)).toEqual({});
  });

  it('replaces the entry if only an unrelated package has a dependency with the new name', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml':
          'packages:\n  - packages/*\ncatalog:\n  foo: 1.0.0\n',
        'package.json': '{ "dependencies": { "foo": "catalog:" } }',
        'packages/a/package.json': '{ "dependencies": { "bar": "1.0.0" } }',
      },
      [fooToBar],
    );

    expect(getContents(res)).toEqual({
      'pnpm-workspace.yaml':
        'packages:\n  - packages/*\ncatalog:\n  bar: 2.0.0\n',
      'package.json': '{ "dependencies": { "bar": "catalog:" } }',
    });
  });

  it('replaces the entry if a package of the workspace is invalid', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml':
          'packages:\n  - packages/*\ncatalog:\n  foo: 1.0.0\n',
        'packages/a/package.json': '{',
      },
      [fooToBar],
    );

    expect(getContents(res)).toEqual({
      'pnpm-workspace.yaml':
        'packages:\n  - packages/*\ncatalog:\n  bar: 2.0.0\n',
    });
  });

  it('keeps the references if a replacement only changes the version', async () => {
    const res = await update(
      {
        'pnpm-workspace.yaml': 'catalog:\n  foo: 1.0.0\n',
        'package.json':
          '{ "peerDependencies": { "foo": "catalog:" }, "devDependencies": { "foo": "catalog:" } }',
      },
      [{ ...fooToBar, newName: 'foo' }],
    );

    expect(getContents(res)).toEqual({
      'pnpm-workspace.yaml': 'catalog:\n  foo: 2.0.0\n',
    });
  });
});
