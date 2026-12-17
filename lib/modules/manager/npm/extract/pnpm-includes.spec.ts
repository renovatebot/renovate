import { codeBlock } from 'common-tags';
import { fs, logger } from '~test/util.ts';
import * as yaml from '../../../../util/yaml.ts';
import type { PnpmWorkspaceFile } from '../schema.ts';
import {
  mergePnpmWorkspacePackages,
  resolvePnpmIncludes,
  sanitizeRootWorkspaceFile,
} from './pnpm-includes.ts';

vi.mock('../../../../util/fs/index.ts');

describe('modules/manager/npm/extract/pnpm-includes', () => {
  const workspaceYamlPath = 'pnpm-workspace.yaml';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('.resolvePnpmIncludes()', () => {
    it('returns no claims or sources for an empty include', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {});

      expect(res.claims.defaultCatalog).toBeFalse();
      expect(res.claims.catalogs).toBeFalse();
      expect(res.claims.catalogNames).toBeInstanceOf(Set);
      expect([...res.claims.catalogNames]).toEqual([]);
      expect(res.claims.overrides).toBeFalse();
      expect(res.claims.packages).toBeFalse();
      expect(res.sources).toEqual([]);
    });

    it('skips config dependency sources', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        '@acme/pnpm-policy': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(res.claims.defaultCatalog).toBeFalse();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping non-local pnpm include source: @acme/pnpm-policy',
      );
    });

    it('skips sources which are not YAML files', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.json': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping pnpm include source which is not a YAML file: ./config/catalog.json',
      );
    });

    it('skips sources outside the repository', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        '../outside.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping pnpm include source outside the repository: ../outside.yaml',
      );
    });

    it('skips the workspace file itself', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './pnpm-workspace.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping pnpm include source of the workspace file itself: ./pnpm-workspace.yaml',
      );
    });

    it('skips sources with invalid settings', async () => {
      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': 'catalog',
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping pnpm include source with invalid settings: ./config/catalog.yaml',
      );
    });

    it('skips missing files', async () => {
      fs.readLocalFile.mockResolvedValueOnce(null);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping missing pnpm include file: config/catalog.yaml',
      );
    });

    it('skips files which fail to parse', async () => {
      fs.readLocalFile.mockResolvedValueOnce('[1,2');
      vi.spyOn(yaml, 'parseSingleYaml').mockImplementationOnce(() => {
        throw new Error('invalid yaml');
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping unparseable pnpm include file: config/catalog.yaml',
      );
    });

    it('skips files which are not a mapping', async () => {
      fs.readLocalFile.mockResolvedValueOnce('foo');

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Skipping unparseable pnpm include file: config/catalog.yaml',
      );
    });

    it('resolves empty and comment-only files without settings', async () => {
      fs.readLocalFile.mockResolvedValueOnce('');
      fs.readLocalFile.mockResolvedValueOnce('# only a comment\n');

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/empty.yaml': ['catalog'],
        './config/comments.yaml': ['catalog'],
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.sources).toEqual([
        { fileName: 'config/empty.yaml', ownsPackages: false },
        { fileName: 'config/comments.yaml', ownsPackages: false },
      ]);
    });

    it('claims the settings a wildcard source defines', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'config/policy.yaml') {
          return Promise.resolve(codeBlock`
            catalog:
              react: ^19.1.0

            catalogs:
              react18:
                react: ^18.0.0

            overrides:
              foo: ^2.0.0

            packages:
              - 'packages/*'
          `);
        }
        return Promise.resolve(null);
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/policy.yaml': '*',
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.claims.catalogs).toBeTrue();
      expect([...res.claims.catalogNames]).toEqual([]);
      expect(res.claims.overrides).toBeTrue();
      expect(res.claims.packages).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/policy.yaml',
          catalog: { react: '^19.1.0' },
          catalogs: { react18: { react: '^18.0.0' } },
          overrides: { foo: '^2.0.0' },
          packages: ['packages/*'],
          ownsPackages: true,
        },
      ]);
    });

    it('claims a default catalog written as catalogs.default', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalogs:
          default:
            react: ^19.1.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/policy.yaml': '*',
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.claims.catalogs).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/policy.yaml',
          catalogs: { default: { react: '^19.1.0' } },
          ownsPackages: false,
        },
      ]);
    });

    it('claims the default catalog from a delegated catalog setting', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalog:
          react: ^19.1.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': ['catalog'],
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.claims.catalogs).toBeFalse();
      expect(res.sources).toEqual([
        {
          fileName: 'config/catalog.yaml',
          catalog: { react: '^19.1.0' },
          ownsPackages: false,
        },
      ]);
    });

    it('claims the default catalog from a delegated catalogs.default setting', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalogs:
          default:
            react: ^19.1.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalog.yaml': ['catalogs.default'],
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.claims.catalogs).toBeFalse();
      expect(res.sources).toEqual([
        {
          fileName: 'config/catalog.yaml',
          catalogs: { default: { react: '^19.1.0' } },
          ownsPackages: false,
        },
      ]);
    });

    it('claims the whole catalogs map', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalogs:
          react18:
            react: ^18.0.0
          vue:
            vue: ^3.0.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/catalogs.yaml': ['catalogs'],
      });

      expect(res.claims.catalogs).toBeTrue();
      expect(res.claims.catalogNames.size).toBe(0);
      expect(res.sources).toEqual([
        {
          fileName: 'config/catalogs.yaml',
          catalogs: {
            react18: { react: '^18.0.0' },
            vue: { vue: '^3.0.0' },
          },
          ownsPackages: false,
        },
      ]);
    });

    it('claims a single named catalog, and not the ones it does not own', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalogs:
          react18:
            react: ^18.0.0
          vue:
            vue: ^3.0.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/react.yaml': ['catalogs.react18', 'catalogs.missing'],
      });

      expect(res.claims.catalogs).toBeFalse();
      expect([...res.claims.catalogNames]).toEqual(['react18', 'missing']);
      expect(res.sources).toEqual([
        {
          fileName: 'config/react.yaml',
          catalogs: { react18: { react: '^18.0.0' } },
          ownsPackages: false,
        },
      ]);
    });

    it('claims delegated packages', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        packages:
          - 'packages/*'
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/workspace.yaml': ['packages'],
      });

      expect(res.claims.packages).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/workspace.yaml',
          packages: ['packages/*'],
          ownsPackages: true,
        },
      ]);
    });

    it('claims delegated packages which the file does not define', async () => {
      fs.readLocalFile.mockResolvedValueOnce('');

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/workspace.yaml': ['packages'],
      });

      expect(res.claims.packages).toBeTrue();
      expect(res.sources).toEqual([
        { fileName: 'config/workspace.yaml', ownsPackages: true },
      ]);
    });

    it('ignores a duplicate claim of the catalogs map', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'config/a.yaml' || fileName === 'config/b.yaml') {
          return Promise.resolve('catalogs:\n  react18:\n    react: ^18.0.0\n');
        }
        return Promise.resolve(null);
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/a.yaml': ['catalogs'],
        './config/b.yaml': ['catalogs'],
      });

      expect(res.claims.catalogs).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/a.yaml',
          catalogs: { react18: { react: '^18.0.0' } },
          ownsPackages: false,
        },
        { fileName: 'config/b.yaml', ownsPackages: false },
      ]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring pnpm include source ./config/b.yaml claiming the catalogs map, which ./config/a.yaml already owns',
      );
    });

    it('ignores a duplicate claim of a named catalog', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'config/a.yaml' || fileName === 'config/b.yaml') {
          return Promise.resolve('catalogs:\n  react18:\n    react: ^18.0.0\n');
        }
        return Promise.resolve(null);
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/a.yaml': ['catalogs.react18'],
        './config/b.yaml': ['catalogs.react18'],
      });

      expect(res.claims.catalogs).toBeFalse();
      expect([...res.claims.catalogNames]).toEqual(['react18']);
      expect(res.sources).toEqual([
        {
          fileName: 'config/a.yaml',
          catalogs: { react18: { react: '^18.0.0' } },
          ownsPackages: false,
        },
        { fileName: 'config/b.yaml', ownsPackages: false },
      ]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring pnpm include source ./config/b.yaml claiming the react18 catalog, which ./config/a.yaml already owns',
      );
    });

    it('ignores duplicate claims of overrides and packages', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'config/a.yaml' || fileName === 'config/b.yaml') {
          return Promise.resolve(
            "overrides:\n  foo: '^2.0.0'\npackages:\n  - 'packages/*'\n",
          );
        }
        return Promise.resolve(null);
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/a.yaml': ['overrides', 'packages'],
        './config/b.yaml': ['overrides', 'packages'],
      });

      expect(res.claims.overrides).toBeTrue();
      expect(res.claims.packages).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/a.yaml',
          overrides: { foo: '^2.0.0' },
          packages: ['packages/*'],
          ownsPackages: true,
        },
        { fileName: 'config/b.yaml', ownsPackages: false },
      ]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring pnpm include source ./config/b.yaml claiming overrides, which ./config/a.yaml already owns',
      );
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring pnpm include source ./config/b.yaml claiming packages, which ./config/a.yaml already owns',
      );
    });

    it('ignores settings which are not supported', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalog:
          react: ^19.1.0
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/deploy.yaml': [
          'nodeLinker',
          'catalog.unused',
          'minimumReleaseAge',
        ],
      });

      expect(res.claims.defaultCatalog).toBeFalse();
      expect(res.claims.catalogs).toBeFalse();
      expect(res.claims.overrides).toBeFalse();
      expect(res.claims.packages).toBeFalse();
      expect(res.sources).toEqual([
        { fileName: 'config/deploy.yaml', ownsPackages: false },
      ]);
    });

    it('ignores duplicate claims of a setting', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'config/a.yaml' || fileName === 'config/b.yaml') {
          return Promise.resolve('catalog:\n  react: ^19.1.0\n');
        }
        return Promise.resolve(null);
      });

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/a.yaml': ['catalog'],
        './config/b.yaml': ['catalog'],
      });

      expect(res.claims.defaultCatalog).toBeTrue();
      expect(res.sources).toEqual([
        {
          fileName: 'config/a.yaml',
          catalog: { react: '^19.1.0' },
          ownsPackages: false,
        },
        { fileName: 'config/b.yaml', ownsPackages: false },
      ]);
      expect(logger.logger.debug).toHaveBeenCalledWith(
        'Ignoring pnpm include source ./config/b.yaml claiming the default catalog, which ./config/a.yaml already owns',
      );
    });

    it('ignores settings with an invalid shape', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        catalog:
          react:
            version: '19.1.0'

        catalogs:
          default:
            react:
              version: '19.1.0'

        packages:
          - packages/*
          - 42

        overrides:
          foo:
            version: '2.0.0'
      `);

      const res = await resolvePnpmIncludes(workspaceYamlPath, {
        './config/broken.yaml': '*',
      });

      expect(res.claims.defaultCatalog).toBeFalse();
      expect(res.claims.catalogs).toBeFalse();
      expect(res.claims.overrides).toBeFalse();
      expect(res.claims.packages).toBeFalse();
      expect(res.sources).toEqual([
        { fileName: 'config/broken.yaml', ownsPackages: false },
      ]);
    });

    it('resolves sources relative to the workspace file', async () => {
      fs.readLocalFile.mockResolvedValueOnce('catalog:\n  react: ^19.1.0\n');

      const res = await resolvePnpmIncludes('packages/pnpm-workspace.yaml', {
        './config/catalog.yaml': ['catalog'],
      });

      expect(res.sources).toEqual([
        {
          fileName: 'packages/config/catalog.yaml',
          catalog: { react: '^19.1.0' },
          ownsPackages: false,
        },
      ]);
    });
  });

  describe('.sanitizeRootWorkspaceFile()', () => {
    it('returns the file unchanged without claims', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalog: { react: '^19.1.0' },
        catalogs: { react18: { react: '^18.0.0' } },
        overrides: { foo: '^2.0.0' },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: false,
        catalogs: false,
        catalogNames: new Set(),
        overrides: false,
        packages: false,
      });

      expect(res).toBe(workspaceFile);
    });

    it('removes a claimed default catalog', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalog: { react: '^19.1.0' },
        catalogs: {
          default: { vue: '^3.0.0' },
          react18: { react: '^18.0.0' },
        },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: true,
        catalogs: false,
        catalogNames: new Set(),
        overrides: false,
        packages: false,
      });

      expect(res.catalog).toBeUndefined();
      expect(res.catalogs).toEqual({ react18: { react: '^18.0.0' } });
    });

    it('removes a claimed default catalog without root catalogs', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalog: { react: '^19.1.0' },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: true,
        catalogs: false,
        catalogNames: new Set(),
        overrides: false,
        packages: false,
      });

      expect(res.catalog).toBeUndefined();
      expect(res.catalogs).toBeUndefined();
    });

    it('removes the catalogs when the last named catalog is claimed', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalogs: { react18: { react: '^18.0.0' } },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: false,
        catalogs: false,
        catalogNames: new Set(['react18']),
        overrides: false,
        packages: false,
      });

      expect(res.catalogs).toBeUndefined();
    });

    it('removes the whole catalogs map when it is claimed', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalog: { react: '^19.1.0' },
        catalogs: { react18: { react: '^18.0.0' } },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: false,
        catalogs: true,
        catalogNames: new Set(),
        overrides: false,
        packages: false,
      });

      expect(res.catalog).toEqual({ react: '^19.1.0' });
      expect(res.catalogs).toBeUndefined();
    });

    it('removes claimed overrides', () => {
      const workspaceFile: PnpmWorkspaceFile = {
        catalog: { react: '^19.1.0' },
        overrides: { foo: '^2.0.0' },
      };

      const res = sanitizeRootWorkspaceFile(workspaceFile, {
        defaultCatalog: false,
        catalogs: false,
        catalogNames: new Set(),
        overrides: true,
        packages: false,
      });

      expect(res.catalog).toEqual({ react: '^19.1.0' });
      expect(res.overrides).toBeUndefined();
    });
  });

  describe('.mergePnpmWorkspacePackages()', () => {
    it('returns the root packages when they are not claimed', () => {
      const res = mergePnpmWorkspacePackages(['packages/*'], {
        claims: {
          defaultCatalog: false,
          catalogs: false,
          catalogNames: new Set(),
          overrides: false,
          packages: false,
        },
        sources: [],
      });

      expect(res).toEqual(['packages/*']);
    });

    it('returns the packages of the owning file', () => {
      const res = mergePnpmWorkspacePackages(['packages/*'], {
        claims: {
          defaultCatalog: false,
          catalogs: false,
          catalogNames: new Set(),
          overrides: false,
          packages: true,
        },
        sources: [
          {
            fileName: 'config/workspace.yaml',
            packages: ['apps/*', 'packages/*'],
            ownsPackages: true,
          },
        ],
      });

      expect(res).toEqual(['apps/*', 'packages/*']);
    });

    it('returns undefined when the owning file defines no packages', () => {
      const res = mergePnpmWorkspacePackages(['packages/*'], {
        claims: {
          defaultCatalog: false,
          catalogs: false,
          catalogNames: new Set(),
          overrides: false,
          packages: true,
        },
        sources: [{ fileName: 'config/workspace.yaml', ownsPackages: true }],
      });

      expect(res).toBeUndefined();
    });
  });
});
