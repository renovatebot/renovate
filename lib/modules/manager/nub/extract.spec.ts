import { fs } from '~test/util.ts';
import { coerceObject } from '../../../util/object.ts';
import { stripNpmrc } from '../npm/npmrc.ts';
import { extractAllPackageFiles } from './extract.ts';

vi.mock('../../../util/fs/index.ts');

describe('modules/manager/nub/extract', () => {
  describe('extractAllPackageFiles()', () => {
    it('ignores non-nub files', async () => {
      await expect(
        extractAllPackageFiles({}, ['package.json']),
      ).resolves.toEqual([]);
    });

    it('ignores missing package.json file', async () => {
      await expect(extractAllPackageFiles({}, ['nub.lock'])).resolves.toEqual(
        [],
      );
    });

    it('ignores invalid package.json file', async () => {
      vi.mocked(fs.readLocalFile).mockResolvedValueOnce('invalid');
      await expect(extractAllPackageFiles({}, ['nub.lock'])).resolves.toEqual(
        [],
      );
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
      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
      expect(packageFiles).toEqual([]);
    });

    it('parses valid package.json file', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({
          name: 'test',
          version: '0.0.1',
          dependencies: {
            dep1: '1.0.0',
          },
        }),
      );
      await expect(
        extractAllPackageFiles({}, ['nub.lock']),
      ).resolves.toMatchObject([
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
          lockFiles: ['nub.lock'],
          managerData: {
            hasPackageManager: false,
            packageJsonName: 'test',
          },
          packageFile: 'package.json',
          packageFileVersion: '0.0.1',
        },
      ]);
    });
    describe('workspaces', () => {
      it('processes workspace package files when workspaces are detected', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');

        vi.mocked(fs.readLocalFile)
          // First call: main package file (with workspaces)
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'test',
              version: '0.0.1',
              dependencies: { dep1: '1.0.0' },
              workspaces: ['packages/*'],
            }),
          )
          // Second call: workspace package file
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'pkg1',
              version: '1.0.0',
              dependencies: { dep2: '2.0.0' },
            }),
          );

        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const matchedFiles = [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ];

        const packageFiles = await extractAllPackageFiles({}, matchedFiles);

        expect(packageFiles).toMatchObject([
          {
            packageFile: 'package.json',
            packageFileVersion: '0.0.1',
            lockFiles: ['nub.lock'],
          },
          {
            packageFile: 'packages/pkg1/package.json',
            packageFileVersion: '1.0.0',
            lockFiles: ['nub.lock'],
          },
        ]);
      });

      it('adds nothing when no file matches the declared workspaces', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile).mockResolvedValueOnce(
          JSON.stringify({
            name: 'test',
            version: '0.0.1',
            dependencies: { dep1: '1.0.0' },
            workspaces: ['packages/*'],
          }),
        );
        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
        ]);

        expect(packageFiles).toMatchObject([{ packageFile: 'package.json' }]);
      });

      it('skips a workspace package file that yields nothing', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile)
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'test',
              version: '0.0.1',
              dependencies: { dep1: '1.0.0' },
              workspaces: ['packages/*'],
            }),
          )
          // the workspace package file cannot be read
          .mockResolvedValueOnce(null);
        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ]);

        expect(packageFiles).toMatchObject([{ packageFile: 'package.json' }]);
      });

      it('skips workspace processing when workspaces is null', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile).mockResolvedValueOnce(
          JSON.stringify({
            name: 'test',
            version: '0.0.1',
            dependencies: { dep1: '1.0.0' },
            workspaces: null,
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ]);

        expect(packageFiles).toMatchObject([
          {
            packageFile: 'package.json',
            packageFileVersion: '0.0.1',
            lockFiles: ['nub.lock'],
          },
        ]);
      });

      it('skips workspace processing when workspaces is not a valid array', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile).mockResolvedValueOnce(
          JSON.stringify({
            name: 'test',
            version: '0.0.1',
            dependencies: { dep1: '1.0.0' },
            workspaces: 'invalid',
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ]);

        expect(packageFiles).toMatchObject([
          {
            packageFile: 'package.json',
            packageFileVersion: '0.0.1',
            lockFiles: ['nub.lock'],
            deps: [
              {
                depName: 'dep1',
                currentValue: '1.0.0',
                datasource: 'npm',
                depType: 'dependencies',
                prettyDepType: 'dependency',
              },
            ],
            extractedConstraints: {},
            managerData: {
              hasPackageManager: false,
              packageJsonName: 'test',
            },
          },
        ]);
      });

      it('processes workspace package files when workspaces is an object with packages property', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');

        vi.mocked(fs.readLocalFile)
          // First call: main package file (with workspaces as object)
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'my-monorepo',
              version: '0.0.1',
              dependencies: { dep1: '1.0.0' },
              workspaces: {
                packages: ['packages/*'],
              },
            }),
          )
          // Second call: workspace package file
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'pkg1',
              version: '1.0.0',
              dependencies: { dep2: '2.0.0' },
            }),
          );

        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const matchedFiles = [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ];

        const packageFiles = await extractAllPackageFiles({}, matchedFiles);

        expect(packageFiles).toMatchObject([
          {
            packageFile: 'package.json',
            packageFileVersion: '0.0.1',
            lockFiles: ['nub.lock'],
          },
          {
            packageFile: 'packages/pkg1/package.json',
            packageFileVersion: '1.0.0',
            lockFiles: ['nub.lock'],
          },
        ]);
      });
    });

    it.each([false, true])(
      'extracts the devEngines nub constraint with array form: %s',
      async (arrayForm) => {
        const runtime = { name: 'nub', version: '1.4.0' };
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'test',
            engines: { nub: '1.2.0' },
            devEngines: {
              runtime: arrayForm ? [runtime] : runtime,
            },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);

        expect(packageFiles).toMatchObject([
          {
            extractedConstraints: { nub: '1.4.0' },
            deps: [
              {
                depName: 'nub',
                depType: 'engines',
                currentValue: '1.2.0',
                datasource: 'npm',
                packageName: '@nubjs/nub',
              },
              {
                depName: 'nub',
                depType: 'devEngines.runtime',
                currentValue: '1.4.0',
                datasource: 'npm',
                packageName: '@nubjs/nub',
              },
            ],
          },
        ]);
      },
    );

    it('extracts nub packageManager pins from the nub CLI package', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({
          name: 'test',
          packageManager: 'nub@0.11.8',
        }),
      );

      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);

      expect(packageFiles).toMatchObject([
        {
          extractedConstraints: { nub: '0.11.8' },
          deps: [
            {
              depName: 'nub',
              depType: 'packageManager',
              currentValue: '0.11.8',
              datasource: 'npm',
              packageName: '@nubjs/nub',
            },
          ],
        },
      ]);
    });

    it('extracts nub devEngines.packageManager pins from the nub CLI package', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({
          name: 'test',
          devEngines: {
            packageManager: { name: 'nub', version: '0.11.8' },
          },
        }),
      );

      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);

      expect(packageFiles).toMatchObject([
        {
          extractedConstraints: { nub: '0.11.8' },
          deps: [
            {
              depName: 'nub',
              depType: 'devEngines.packageManager',
              currentValue: '0.11.8',
              datasource: 'npm',
              packageName: '@nubjs/nub',
            },
          ],
        },
      ]);
    });

    it('extracts .npmrc from sibling or parent directory', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, configFile): Promise<string | null> => {
          if (packageFile === 'package.json' && configFile === '.npmrc') {
            return Promise.resolve('.npmrc');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === '.npmrc') {
          return Promise.resolve('registry=https://custom.registry.com\n');
        }
        if (fileName === 'package.json') {
          return Promise.resolve(
            JSON.stringify({
              name: 'test',
              version: '0.0.1',
              dependencies: { dep1: '1.0.0' },
            }),
          );
        }
        return Promise.resolve(null);
      });

      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
      expect(packageFiles).toHaveLength(1);
      expect(packageFiles[0].npmrc).toBe(
        'registry=https://custom.registry.com\n',
      );
      expect(packageFiles[0].managerData?.repoNpmrc).toMatchObject({
        fileName: '.npmrc',
        content: 'registry=https://custom.registry.com\n',
      });
      expect(packageFiles[0].managerData?.npmrcFileName).toBe('.npmrc');
    });

    it('marks an unreadable repository .npmrc to be read from disk again', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.findLocalSiblingOrParent.mockResolvedValue('.npmrc');
      fs.readLocalFile
        .mockResolvedValueOnce(
          JSON.stringify({ name: 'test', dependencies: { dep1: '1.0.0' } }),
        )
        .mockResolvedValueOnce(null);

      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);

      expect(packageFiles[0]).not.toHaveProperty('npmrc');
      expect(stripNpmrc(packageFiles)[0].managerData).toMatchObject({
        npmrcFileName: '.npmrc',
        uncachedNpmrcFileName: '.npmrc',
      });
    });

    it('does not store a repository .npmrc when there is none', async () => {
      fs.getSiblingFileName.mockReturnValueOnce('package.json');
      fs.findLocalSiblingOrParent.mockResolvedValue(null);
      fs.readLocalFile.mockResolvedValueOnce(
        JSON.stringify({ name: 'test', dependencies: { dep1: '1.0.0' } }),
      );

      const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);

      expect(packageFiles).toHaveLength(1);
      expect(
        Object.keys(coerceObject(packageFiles[0].managerData)),
      ).not.toContain('repoNpmrc');
      expect(packageFiles[0].managerData?.npmrcFileName).toBeNull();
    });

    describe('catalogs', () => {
      it('ignores invalid catalog values', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'my-monorepo',
            dependencies: { dep1: '1.0.0' },
            catalog: 'not-an-object',
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toMatchObject([
          { depType: 'dependencies', depName: 'dep1', currentValue: '1.0.0' },
        ]);
      });

      it('keeps valid catalog entries when some values are malformed', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'my-monorepo',
            catalog: { react: '^19.0.0', broken: 42 },
            catalogs: { testing: { jest: '30.0.0' }, invalid: 'not-an-object' },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toMatchObject([
          { depType: 'nub.catalog.default', depName: 'react' },
          { depType: 'nub.catalog.testing', depName: 'jest' },
        ]);
        expect(packageFiles[0].deps).toHaveLength(2);
      });

      it('extracts top-level catalogs from root package.json', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'my-monorepo',
            dependencies: { dep1: '1.0.0' },
            catalog: { react: '^19.0.0' },
            catalogs: { testing: { jest: '30.0.0' } },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toMatchObject([
          { depType: 'dependencies', depName: 'dep1', currentValue: '1.0.0' },
          {
            depType: 'nub.catalog.default',
            depName: 'react',
            currentValue: '^19.0.0',
            prettyDepType: 'nub.catalog.default',
          },
          {
            depType: 'nub.catalog.testing',
            depName: 'jest',
            currentValue: '30.0.0',
            prettyDepType: 'nub.catalog.testing',
          },
        ]);
      });

      it('extracts catalogs nested under workspaces object', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'my-monorepo',
            workspaces: {
              packages: ['packages/*'],
              catalog: { react: '^19.0.0' },
              catalogs: { testing: { jest: '30.0.0' } },
            },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toMatchObject([
          {
            depType: 'nub.catalog.default',
            depName: 'react',
            currentValue: '^19.0.0',
          },
          {
            depType: 'nub.catalog.testing',
            depName: 'jest',
            currentValue: '30.0.0',
          },
        ]);
      });

      it('merges catalogs defined in multiple places', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'my-monorepo',
            catalog: { react: '^19.0.0' },
            catalogs: {
              default: { 'react-dom': '^19.0.0' },
              testing: { jest: '30.0.0' },
            },
            workspaces: {
              packages: ['packages/*'],
              catalog: { lodash: '4.17.21' },
              catalogs: { testing: { jest: '29.0.0', vitest: '3.0.0' } },
            },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toEqual([
          expect.objectContaining({
            depType: 'nub.catalog.default',
            depName: 'lodash',
            currentValue: '4.17.21',
          }),
          expect.objectContaining({
            depType: 'nub.catalog.default',
            depName: 'react',
            currentValue: '^19.0.0',
          }),
          expect.objectContaining({
            depType: 'nub.catalog.default',
            depName: 'react-dom',
            currentValue: '^19.0.0',
          }),
          expect.objectContaining({
            depType: 'nub.catalog.testing',
            depName: 'jest',
            currentValue: '29.0.0',
          }),
          expect.objectContaining({
            depType: 'nub.catalog.testing',
            depName: 'vitest',
            currentValue: '3.0.0',
          }),
        ]);
      });

      it('prefers workspaces catalogs over top-level catalogs', async () => {
        fs.getSiblingFileName.mockReturnValueOnce('package.json');
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({
            name: 'catalog-repro',
            private: true,
            catalog: { lodash: '4.17.20' },
            workspaces: {
              packages: ['packages/*'],
              catalog: { lodash: '4.17.21' },
            },
          }),
        );

        const packageFiles = await extractAllPackageFiles({}, ['nub.lock']);
        expect(packageFiles).toHaveLength(1);
        expect(packageFiles[0].deps).toEqual([
          expect.objectContaining({
            depType: 'nub.catalog.default',
            depName: 'lodash',
            currentValue: '4.17.21',
          }),
        ]);
      });

      it('does not extract catalogs from workspace packages', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile)
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'my-monorepo',
              workspaces: ['packages/*'],
              catalog: { react: '^19.0.0' },
            }),
          )
          .mockResolvedValueOnce(
            JSON.stringify({
              name: 'pkg1',
              dependencies: { react: 'catalog:' },
              catalog: { lodash: '4.17.21' },
            }),
          );
        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ]);

        expect(packageFiles).toMatchObject([
          {
            packageFile: 'package.json',
            deps: [{ depType: 'nub.catalog.default', depName: 'react' }],
          },
          {
            packageFile: 'packages/pkg1/package.json',
            deps: [{ depType: 'dependencies', depName: 'react' }],
          },
        ]);
      });

      it('skips workspace packages that fail to parse', async () => {
        vi.mocked(fs.getSiblingFileName).mockReturnValue('package.json');
        vi.mocked(fs.readLocalFile)
          .mockResolvedValueOnce(
            JSON.stringify({ name: 'my-monorepo', workspaces: ['packages/*'] }),
          )
          .mockResolvedValueOnce('invalid json');
        vi.mocked(fs.getParentDir).mockReturnValueOnce('');

        const packageFiles = await extractAllPackageFiles({}, [
          'nub.lock',
          'package.json',
          'packages/pkg1/package.json',
        ]);

        expect(packageFiles).toMatchObject([{ packageFile: 'package.json' }]);
      });
    });
  });
});
