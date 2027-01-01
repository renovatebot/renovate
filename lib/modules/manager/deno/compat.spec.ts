import { mkdir, writeFile } from 'node:fs/promises';
import tmp from 'tmp-promise';
import upath from 'upath';
import { fs } from '../../../../test/util.ts';
import { GlobalConfig } from '../../../config/global.ts';
import {
  collectPackageJson,
  detectNodeCompatWorkspaces,
  extractDenoCompatiblePackageJson,
} from './compat.ts';

vi.mock('../../../util/fs/index.ts');

async function createFiles(root: string, files: string[]): Promise<void> {
  for (const file of files) {
    const fileName = upath.join(root, file);
    await mkdir(upath.dirname(fileName), { recursive: true });
    await writeFile(fileName, '{}');
  }
}

describe('modules/manager/deno/compat', () => {
  describe('extractDenoCompatiblePackageJson()', () => {
    it('returns null if invalid package.json', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce('invalid');
      const result = await extractDenoCompatiblePackageJson('package.json');
      expect(result).toBeNull();
    });

    it('handles null response', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(
        // This package.json returns null from the extractor
        JSON.stringify({
          _id: 1,
          _args: 1,
          _from: 1,
        }),
      );
      const result = await extractDenoCompatiblePackageJson('package.json');
      expect(result).toBeNull();
    });

    it('ignores workspaces given as an object', async () => {
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({
          name: 'root',
          workspaces: { packages: ['packages/*'] },
          dependencies: {
            dep1: '1.0.0',
          },
        }),
      );

      const result = await extractDenoCompatiblePackageJson('package.json');

      expect(result?.managerData).toEqual({
        packageName: 'root',
        workspaces: undefined,
      });
    });
  });

  describe('collectPackageJson()', () => {
    let localDir: tmp.DirectoryResult;

    beforeAll(async () => {
      localDir = await tmp.dir({ unsafeCleanup: true });
      GlobalConfig.set({ localDir: localDir.path });
      await createFiles(localDir.path, [
        'packages/pkg1/package.json',
        'workspace/package.json',
      ]);
    });

    afterAll(async () => {
      await localDir.cleanup();
    });

    it('node-compat package.json', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({
          dependencies: {
            dep1: '1.0.0',
          },
        }),
      );
      await expect(collectPackageJson('deno.lock')).resolves.toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'dep1',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
          ],
          extractedConstraints: {},
          lockFiles: ['deno.lock'],
          managerData: {
            workspaces: undefined,
          },
          packageFile: 'package.json',
        },
      ]);
    });

    it('skips nested package.json when no workspaces are declared', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile
        .mockResolvedValueOnce(
          JSON.stringify({
            dependencies: {
              dep1: '1.0.0',
            },
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            dependencies: {
              dep2: '2.0.0',
            },
          }),
        );
      await expect(collectPackageJson('deno.lock')).resolves.toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'dep1',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
          ],
          extractedConstraints: {},
          lockFiles: ['deno.lock'],
          managerData: {
            workspaces: undefined,
          },
          packageFile: 'package.json',
        },
      ]);
    });

    it('handles workspaces with valid workspace member', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile
        .mockResolvedValueOnce(
          JSON.stringify({
            workspaces: ['packages/*'],
            dependencies: {
              dep1: '1.0.0',
            },
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            dependencies: {
              dep2: '2.0.0',
            },
          }),
        );
      await expect(collectPackageJson('deno.lock')).resolves.toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'dep1',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
          ],
          extractedConstraints: {},
          lockFiles: ['deno.lock'],
          managerData: {
            workspaces: ['packages/*'],
          },
          packageFile: 'package.json',
        },
        {
          deps: [
            {
              currentValue: '2.0.0',
              datasource: 'npm',
              depName: 'dep2',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
          ],
          extractedConstraints: {},
          lockFiles: ['deno.lock'],
          managerData: {
            packageName: undefined,
            workspaces: undefined,
          },
          packageFile: 'packages/pkg1/package.json',
        },
      ]);
    });

    it('returns empty array when rootPackageFile is null', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(null);
      const result = await collectPackageJson('deno.lock');
      expect(result).toEqual([]);
    });

    it('handles null packageFile in workspace members', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile
        .mockResolvedValueOnce(
          JSON.stringify({
            workspaces: ['workspace'],
            dependencies: {
              dep1: '1.0.0',
            },
          }),
        )
        .mockResolvedValueOnce(null);
      const result = await collectPackageJson('deno.lock');
      expect(result).toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'dep1',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
          ],
          extractedConstraints: {},
          lockFiles: ['deno.lock'],
          managerData: {
            workspaces: ['workspace'],
          },
          packageFile: 'package.json',
        },
      ]);
    });
  });

  describe('detectNodeCompatWorkspaces()', () => {
    let localDir: tmp.DirectoryResult;

    beforeAll(async () => {
      localDir = await tmp.dir({ unsafeCleanup: true });
      GlobalConfig.set({ localDir: localDir.path });
      await createFiles(localDir.path, [
        'package.json',
        'node_modules/top/package.json',
        'other/o/package.json',
        'packages/a/package.json',
        'packages/b/package.json',
        'packages/b/nested/c/package.json',
        'packages/b/node_modules/dep/package.json',
        'packages/bower_components/x/package.json',
        'packages/both/package.json',
        'packages/both/package.yaml',
        'packages/.hidden/package.json',
        'packages/json5/package.json5',
        'packages/test/t/package.json',
        'packages/tests/u/package.json',
        'packages/yaml/package.yaml',
        'packages/empty/readme.md',
      ]);
    });

    afterAll(async () => {
      await localDir.cleanup();
    });

    function detect(
      workspaces: string[] | undefined,
      packageFile = 'package.json',
    ) {
      return detectNodeCompatWorkspaces({
        packageFile,
        managerData: { workspaces },
      });
    }

    it('returns no packages without workspaces', async () => {
      await expect(detect(undefined)).resolves.toEqual({ packagePaths: [] });
      await expect(detect([])).resolves.toEqual({ packagePaths: [] });
    });

    it('matches the direct children of a directory', async () => {
      await expect(detect(['packages/*'])).resolves.toEqual({
        workspaces: ['packages/*'],
        packagePaths: [
          'packages/a/package.json',
          'packages/b/package.json',
          'packages/both/package.json',
          'packages/both/package.json',
          'packages/json5/package.json',
          'packages/yaml/package.json',
        ],
      });
    });

    it('matches nested packages with ** and keeps test directories', async () => {
      await expect(detect(['packages/**'])).resolves.toEqual({
        workspaces: ['packages/**'],
        packagePaths: [
          'packages/a/package.json',
          'packages/b/package.json',
          'packages/b/nested/c/package.json',
          'packages/both/package.json',
          'packages/both/package.json',
          'packages/json5/package.json',
          'packages/test/t/package.json',
          'packages/tests/u/package.json',
          'packages/yaml/package.json',
        ],
      });
    });

    it('never matches node_modules or bower_components', async () => {
      await expect(detect(['**'])).resolves.toEqual({
        workspaces: ['**'],
        packagePaths: [
          'package.json',
          'other/o/package.json',
          'packages/a/package.json',
          'packages/b/package.json',
          'packages/b/nested/c/package.json',
          'packages/both/package.json',
          'packages/both/package.json',
          'packages/json5/package.json',
          'packages/test/t/package.json',
          'packages/tests/u/package.json',
          'packages/yaml/package.json',
        ],
      });
    });

    it('excludes negated patterns', async () => {
      await expect(
        detect([
          'packages/**',
          '!packages/b/**',
          '!**/test/**',
          '!packages/yaml',
        ]),
      ).resolves.toEqual({
        workspaces: [
          'packages/**',
          '!packages/b/**',
          '!**/test/**',
          '!packages/yaml',
        ],
        packagePaths: [
          'packages/a/package.json',
          'packages/both/package.json',
          'packages/both/package.json',
          'packages/json5/package.json',
          'packages/tests/u/package.json',
        ],
      });
    });

    it('ignores a negated pattern that matches nothing', async () => {
      await expect(detect(['packages/a', '!packages/b'])).resolves.toEqual({
        workspaces: ['packages/a', '!packages/b'],
        packagePaths: ['packages/a/package.json'],
      });
    });

    it('matches the root directory with a dot', async () => {
      await expect(detect(['.', 'other/*'])).resolves.toEqual({
        workspaces: ['.', 'other/*'],
        packagePaths: ['package.json', 'other/o/package.json'],
      });
    });

    it('accepts leading ./ and trailing / in patterns', async () => {
      await expect(detect(['./packages/a', 'packages/b/'])).resolves.toEqual({
        workspaces: ['./packages/a', 'packages/b/'],
        packagePaths: ['packages/a/package.json', 'packages/b/package.json'],
      });
    });

    it('skips directories without a manifest', async () => {
      await expect(
        detect(['packages/empty', 'packages/missing']),
      ).resolves.toEqual({
        workspaces: ['packages/empty', 'packages/missing'],
        packagePaths: [],
      });
    });

    it('lists packages once per pattern match and deduplicates repeated patterns', async () => {
      await expect(detect(['packages/a', 'packages/*'])).resolves.toEqual({
        workspaces: ['packages/a', 'packages/*'],
        packagePaths: [
          'packages/a/package.json',
          'packages/b/package.json',
          'packages/both/package.json',
          'packages/both/package.json',
          'packages/json5/package.json',
          'packages/yaml/package.json',
        ],
      });
    });

    it('matches hidden directories only when named explicitly', async () => {
      await expect(detect(['packages/.hidden'])).resolves.toEqual({
        workspaces: ['packages/.hidden'],
        packagePaths: ['packages/.hidden/package.json'],
      });
    });

    it('supports braces and character classes', async () => {
      await expect(
        detect(['packages/{a,b}', 'packages/[j]*']),
      ).resolves.toEqual({
        workspaces: ['packages/{a,b}', 'packages/[j]*'],
        packagePaths: [
          'packages/a/package.json',
          'packages/b/package.json',
          'packages/json5/package.json',
        ],
      });
    });

    it('resolves patterns relative to the package file', async () => {
      await expect(detect(['*'], 'other/package.json')).resolves.toEqual({
        workspaces: ['*'],
        packagePaths: ['other/o/package.json'],
      });
    });
  });
});
