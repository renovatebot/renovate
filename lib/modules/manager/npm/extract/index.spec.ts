import { codeBlock } from 'common-tags';
import { Fixtures } from '~test/fixtures.ts';
import { fs } from '~test/util.ts';
import { logger } from '../../../../logger/index.ts';
import type { ExtractConfig, NpmrcPackageFile } from '../../types.ts';
import { extractAllPackageFiles } from '../index.ts';
import type { NpmManagerData } from '../types.ts';
import * as npmExtract from './index.ts';
import { postExtract } from './post/index.ts';

vi.mock('../../../../util/fs/index.ts');

const defaultExtractConfig = {
  skipInstalls: null,
} satisfies ExtractConfig;

const input01Content = Fixtures.get('inputs/01.json', '..');
const input02Content = Fixtures.get('inputs/02.json', '..');
const input01GlobContent = Fixtures.get('inputs/01-glob.json', '..');
const workspacesContent = Fixtures.get('inputs/workspaces.json', '..');
const vendorisedContent = Fixtures.get('is-object.json', '..');
const invalidNameContent = Fixtures.get('invalid-name.json', '..');

describe('modules/manager/npm/extract/index', () => {
  describe('.extractPackageFile()', () => {
    beforeEach(async () => {
      const realFs = await vi.importActual<typeof fs>(
        '../../../../util/fs/index.ts',
      );
      fs.readLocalFile.mockResolvedValue(null);
      fs.localPathExists.mockResolvedValue(false);
      fs.getSiblingFileName.mockImplementation(realFs.getSiblingFileName);
    });

    it('returns null if cannot parse', async () => {
      const res = await npmExtract.extractPackageFile(
        'not json',
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toBeNull();
    });

    it('catches invalid names', async () => {
      const res = await npmExtract.extractPackageFile(
        invalidNameContent,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toEqual([
        {
          depName: 'kgabis/parson',
          depType: 'dependencies',
          prettyDepType: 'dependency',
          skipReason: 'invalid-name',
        },
      ]);
    });

    it('ignores vendorised package.json', async () => {
      const res = await npmExtract.extractPackageFile(
        vendorisedContent,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toBeNull();
    });

    it('throws error if non-root renovate config', async () => {
      await expect(
        npmExtract.extractPackageFile(
          '{ "renovate": {} }',
          'backend/package.json',
          defaultExtractConfig,
        ),
      ).rejects.toThrow('config-validation');
    });

    it('returns null if no deps', async () => {
      const res = await npmExtract.extractPackageFile(
        '{ "renovate": {} }',
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toBeNull();
    });

    it('handles invalid', async () => {
      const res = await npmExtract.extractPackageFile(
        '{"dependencies": true, "devDependencies": []}',
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toBeNull();
    });

    it('returns an array of dependencies', async () => {
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        { depName: 'autoprefixer', currentValue: '6.5.0' },
        { depName: 'bower', currentValue: '~1.6.0' },
        { depName: 'browserify', currentValue: '13.1.0' },
        { depName: 'browserify-css', currentValue: '0.9.2' },
        { depName: 'cheerio', currentValue: '=0.22.0' },
        { depName: 'config', currentValue: '1.21.0' },
        { depName: 'enabled', skipReason: 'invalid-value' },
        { depName: 'angular', currentValue: '^1.5.8' },
        { depName: 'angular-touch', currentValue: '1.5.8' },
        { depName: 'angular-sanitize', currentValue: '1.5.8' },
        { depName: '@angular/core', currentValue: '4.0.0-beta.1' },
        { depName: 'config', currentValue: '1.21.0', depType: 'resolutions' },
        {
          depName: '@angular/cli',
          currentValue: '8.0.0',
          depType: 'resolutions',
        },
        { depName: 'angular', currentValue: '1.33.0', depType: 'resolutions' },
        { depName: 'glob', currentValue: '1.0.0', depType: 'resolutions' },
      ]);
    });

    it('returns an array of dependencies with resolution comments', async () => {
      const res = await npmExtract.extractPackageFile(
        input01GlobContent,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toHaveLength(13);
      expect(res?.deps?.slice(11)).toEqual([
        {
          depName: undefined,
          depType: 'resolutions',
          managerData: { key: '//' },
          prettyDepType: 'resolutions',
          skipReason: 'invalid-name',
        },
        {
          depName: 'config',
          currentValue: '1.21.0',
          datasource: 'npm',
          depType: 'resolutions',
          managerData: { key: '**/config' },
          prettyDepType: 'resolutions',
        },
      ]);
    });

    it('finds a lock file', async () => {
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'yarn.lock') {
          return Promise.resolve('# yarn.lock');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        managerData: { yarnLock: 'yarn.lock' },
      });
    });

    it('warns when multiple lock files found', async () => {
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'yarn.lock') {
          return Promise.resolve('# yarn.lock');
        }
        if (fileName === 'package-lock.json') {
          return Promise.resolve('# package-lock.json');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        defaultExtractConfig,
      );

      expect(logger.warn).toHaveBeenCalledWith(
        'Updating multiple npm lock files is deprecated and support will be removed in future versions.',
      );
      expect(res).toMatchObject({
        managerData: {
          npmLock: 'package-lock.json',
          yarnLock: 'yarn.lock',
        },
      });
    });

    it('finds and filters .npmrc', async () => {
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
          return Promise.resolve('save-exact = true\npackage-lock = false\n');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        {},
      );
      expect(res?.npmrc).toBe('save-exact = true\n');
    });

    it('uses config.npmrc if no .npmrc is returned from search', async () => {
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        { ...defaultExtractConfig, npmrc: 'config-npmrc' },
      );
      expect(res?.npmrc).toBe('config-npmrc');
    });

    it('uses config.npmrc if no .npmrc exists', async () => {
      fs.readLocalFile.mockResolvedValueOnce(null);
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        { ...defaultExtractConfig, npmrc: 'config-npmrc' },
      );
      expect(res?.npmrc).toBe('config-npmrc');
    });

    it('omits npmrc if the .npmrc cannot be read', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, configFile): Promise<string | null> => {
          if (packageFile === 'package.json' && configFile === '.npmrc') {
            return Promise.resolve('.npmrc');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockResolvedValue(null);

      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        { ...defaultExtractConfig, npmrc: 'config-npmrc' },
      );

      expect(res).not.toHaveProperty('npmrc');
      expect(res?.managerData?.npmrcFileName).toBe('.npmrc');
    });

    it('uses config.npmrc if .npmrc does exist but npmrcMerge=false', async () => {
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
          return Promise.resolve('repo-npmrc\n');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        { npmrc: 'config-npmrc' },
      );
      expect(res?.npmrc).toBe('config-npmrc');
    });

    it('merges config.npmrc and repo .npmrc when npmrcMerge=true', async () => {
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
          return Promise.resolve('repo-npmrc\n');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        { npmrc: 'config-npmrc', npmrcMerge: true },
      );
      expect(res?.npmrc).toBe(`config-npmrc\nrepo-npmrc\n`);
    });

    it('finds and filters .npmrc with variables', async () => {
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
          return Promise.resolve(
            'registry=https://registry.npmjs.org\n//registry.npmjs.org/:_authToken=${NPM_AUTH_TOKEN}\n',
          );
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        {},
      );
      expect(res?.npmrc).toBe('registry=https://registry.npmjs.org\n');
    });

    it('reads registryUrls from .yarnrc.yml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (packageFile === 'package.json' && otherFile === '.yarnrc.yml') {
            return Promise.resolve('.yarnrc.yml');
          }
          return Promise.resolve(null);
        },
      );

      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === '.yarnrc.yml') {
          return Promise.resolve(
            'npmRegistryServer: https://registry.example.com',
          );
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly(['https://registry.example.com']);
    });

    it('reads registryUrls from .yarnrc', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (packageFile === 'package.json' && otherFile === '.yarnrc') {
            return Promise.resolve('.yarnrc');
          }
          return Promise.resolve(null);
        },
      );

      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === '.yarnrc') {
          return Promise.resolve('registry "https://registry.example.com"');
        }
        return Promise.resolve(null);
      });

      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly(['https://registry.example.com']);
    });

    it('resolves registry URLs using the package name if set', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (packageFile === 'package.json' && otherFile === '.yarnrc.yml') {
            return Promise.resolve('.yarnrc.yml');
          }
          return Promise.resolve(null);
        },
      );

      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === '.yarnrc.yml') {
          return Promise.resolve(codeBlock`
            npmScopes:
              yarnpkg:
                  npmRegistryServer: https://registry.example.com
          `);
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        '{"packageManager": "yarn@4.1.1"}',
        'package.json',
        {},
      );
      expect(res?.deps).toEqual([
        expect.objectContaining({
          depName: 'yarn',
          registryUrls: ['https://registry.example.com'],
        }),
      ]);
    });

    it('reads scoped registryUrls from pnpm-workspace.yaml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            registries:
              "@babel": https://private.example.com/
          `);
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(res?.deps).toMatchObject([
        {
          depName: '@babel/core',
          registryUrls: ['https://private.example.com/'],
        },
        { depName: 'config' },
        { depName: 'express>cookie' },
      ]);
      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly(['https://private.example.com/', undefined]);
    });

    it('reads url-keyed registries from pnpm-workspace.yaml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            registries:
              https://private.example.com/:
                serverType: artifactory
                scopes: ["@babel"]
              https://default.example.com/:
                scopes: ["@"]
          `);
        }
        return Promise.resolve(null);
      });

      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );

      expect(res?.deps).toMatchObject([
        {
          depName: '@babel/core',
          registryUrls: ['https://private.example.com/'],
        },
        { depName: 'config', registryUrls: ['https://default.example.com/'] },
        {
          depName: 'express>cookie',
          registryUrls: ['https://default.example.com/'],
        },
      ]);
    });

    it('reads top-level registry from pnpm-workspace.yaml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve('registry: https://private.example.com/');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(res?.deps.flatMap((dep) => dep.registryUrls)).toEqual([
        'https://private.example.com/',
        'https://private.example.com/',
        'https://private.example.com/',
      ]);
    });

    it('skips pnpm-workspace.yaml registry values containing env vars', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            registries:
              "@babel": https://\${TOKEN}.example.com/
          `);
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly([undefined]);
    });

    it('does not set pnpm-workspace.yaml registryUrls for non-npm deps', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve('registry: https://private.example.com/');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        '{"dependencies":{"a":"github:owner/a#v1.1.0"}}',
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        { depName: 'a', datasource: 'github-tags' },
      ]);
      expect(res?.deps[0].registryUrls).toBeUndefined();
    });

    it('ignores an unusable registries setting in pnpm-workspace.yaml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve('registries: not-an-object');
        }
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );
      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly([undefined]);
    });

    it('ignores an unparseable pnpm-workspace.yaml', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (
            packageFile === 'package.json' &&
            otherFile === 'pnpm-workspace.yaml'
          ) {
            return Promise.resolve('pnpm-workspace.yaml');
          }
          return Promise.resolve(null);
        },
      );
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve('packages: not-an-array');
        }
        return Promise.resolve(null);
      });

      const res = await npmExtract.extractPackageFile(
        input02Content,
        'package.json',
        {},
      );

      expect(
        res?.deps.flatMap((dep) => dep.registryUrls),
      ).toBeArrayIncludingOnly([undefined]);
      expect(logger.debug).toHaveBeenCalledWith(
        {
          packageFile: 'pnpm-workspace.yaml',
          err: expect.any(Error),
        },
        'Failed to parse pnpm-workspace.yaml',
      );
    });

    it('finds complex yarn workspaces', async () => {
      fs.readLocalFile.mockImplementation((): Promise<any> => {
        return Promise.resolve(null);
      });
      const res = await npmExtract.extractPackageFile(
        workspacesContent,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        managerData: { workspacesPackages: ['packages/*'] },
      });
    });

    it('extracts engines', async () => {
      const pJson = {
        dependencies: {
          angular: '1.6.0',
        },
        devDependencies: {
          '@angular/cli': '1.6.0',
          foo: '*',
          bar: 'file:../foo/bar',
          baz: '',
          other: 'latest',
        },
        engines: {
          atom: '>=1.7.0 <2.0.0',
          node: '>= 8.9.2',
          npm: '^8.0.0',
          pnpm: '^1.2.0',
          yarn: 'disabled',
          vscode: '>=1.49.3',
        },
        main: 'index.js',
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          { depName: 'angular', currentValue: '1.6.0' },
          { depName: '@angular/cli', currentValue: '1.6.0' },
          { depName: 'foo', currentValue: '*' },
          {
            depName: 'bar',
            currentValue: 'file:../foo/bar',
            skipReason: 'file',
          },
          { depName: 'baz', currentValue: '', skipReason: 'empty' },
          {
            depName: 'other',
            currentValue: 'latest',
            skipReason: 'unspecified-version',
          },
          {
            depName: 'atom',
            currentValue: '>=1.7.0 <2.0.0',
            depType: 'engines',
            skipReason: 'unknown-engines',
          },
          {
            depName: 'node',
            currentValue: '>= 8.9.2',
            datasource: 'node-version',
            depType: 'engines',
          },
          {
            depName: 'npm',
            currentValue: '^8.0.0',
            datasource: 'npm',
            depType: 'engines',
          },
          {
            depName: 'pnpm',
            currentValue: '^1.2.0',
            datasource: 'npm',
            depType: 'engines',
          },
          {
            depName: 'yarn',
            currentValue: 'disabled',
            depType: 'engines',
            skipReason: 'unspecified-version',
          },
          {
            depName: 'vscode',
            currentValue: '>=1.49.3',
            datasource: 'github-tags',
            depType: 'engines',
            packageName: 'microsoft/vscode',
          },
        ],
        extractedConstraints: {
          node: '>= 8.9.2',
          npm: '^8.0.0',
          pnpm: '^1.2.0',
          vscode: '>=1.49.3',
        },
      });
    });

    it('extracts volta', async () => {
      const pJson = {
        main: 'index.js',
        engines: {
          node: '8.9.2',
        },
        volta: {
          node: '8.9.2',
          yarn: '1.12.3',
          npm: '5.9.0',
          pnpm: '6.11.2',
          invalid: '1.0.0',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        { depName: 'node', depType: 'engines' },
        {
          depName: 'node',
          depType: 'volta',
          currentValue: '8.9.2',
          datasource: 'node-version',
        },
        {
          depName: 'yarn',
          depType: 'volta',
          currentValue: '1.12.3',
          datasource: 'npm',
        },
        {
          depName: 'npm',
          depType: 'volta',
          currentValue: '5.9.0',
          datasource: 'npm',
        },
        {
          depName: 'pnpm',
          depType: 'volta',
          currentValue: '6.11.2',
          datasource: 'npm',
        },
        {
          depName: 'invalid',
          depType: 'volta',
          currentValue: '1.0.0',
          skipReason: 'unknown-volta',
        },
      ]);
    });

    it('extracts volta yarn unspecified-version', async () => {
      const pJson = {
        main: 'index.js',
        engines: {
          node: '8.9.2',
        },
        volta: {
          node: '8.9.2',
          yarn: 'unknown',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        { depName: 'node', depType: 'engines' },
        { depName: 'node', depType: 'volta' },
        {
          depName: 'yarn',
          depType: 'volta',
          currentValue: 'unknown',
          skipReason: 'unspecified-version',
        },
      ]);
    });

    it('extracts volta yarn higher than 1', async () => {
      const pJson = {
        main: 'index.js',
        engines: {
          node: '16.0.0',
        },
        volta: {
          node: '16.0.0',
          yarn: '3.2.4',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );

      expect(res).toMatchObject({
        deps: [
          {},
          {
            commitMessageTopic: 'Node.js',
            currentValue: '16.0.0',
            datasource: 'node-version',
            depName: 'node',
            depType: 'volta',
            prettyDepType: 'volta',
          },
          {
            commitMessageTopic: 'Yarn',
            currentValue: '3.2.4',
            datasource: 'npm',
            depName: 'yarn',
            depType: 'volta',
            prettyDepType: 'volta',
            packageName: '@yarnpkg/cli-dist',
          },
        ],
      });
    });

    it('extracts non-npmjs', async () => {
      const pJson = {
        dependencies: {
          a: 'github:owner/a',
          b: 'github:owner/b#master',
          c: 'github:owner/c#v1.1.0',
          d: 'github:owner/d#a7g3eaf',
          e: 'github:owner/e#49b5aca613b33c5b626ae68c03a385f25c142f55',
          f: 'owner/f#v2.0.0',
          g: 'gitlab:owner/g#v1.0.0',
          h: 'github:-hello/world#v1.0.0',
          i: '@foo/bar#v2.0.0',
          j: 'github:frank#v0.0.1',
          k: 'github:owner/k#49b5aca',
          l: 'github:owner/l.git#abcdef0',
          m: 'https://github.com/owner/m.git#v1.0.0',
          n: 'git+https://github.com/owner/n#v2.0.0',
          o: 'git@github.com:owner/o.git#v2.0.0',
          p: 'Owner/P.git#v2.0.0',
          q: 'github:owner/q#semver:1.1.0',
          r: 'github:owner/r#semver:^1.0.0',
          s: 'github:owner/repo.with.dots#v1.0.0',
          t: 'git@github.com:owner/repo.with.dots.git#v1.0.0',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        { depName: 'a', skipReason: 'unspecified-version' },
        { depName: 'b', skipReason: 'unversioned-reference' },
        {
          depName: 'c',
          currentValue: 'v1.1.0',
          datasource: 'github-tags',
          packageName: 'owner/c',
          sourceUrl: 'https://github.com/owner/c',
        },
        {
          depName: 'd',
          currentValue: 'github:owner/d#a7g3eaf',
          skipReason: 'unversioned-reference',
        },
        {
          depName: 'e',
          currentValue: null,
          currentDigest: '49b5aca613b33c5b626ae68c03a385f25c142f55',
          datasource: 'github-tags',
          packageName: 'owner/e',
          sourceUrl: 'https://github.com/owner/e',
        },
        {
          depName: 'f',
          currentValue: 'v2.0.0',
          datasource: 'github-tags',
          packageName: 'owner/f',
          sourceUrl: 'https://github.com/owner/f',
        },
        {
          depName: 'g',
          currentValue: 'gitlab:owner/g#v1.0.0',
          skipReason: 'unspecified-version',
        },
        {
          depName: 'h',
          currentValue: 'github:-hello/world#v1.0.0',
          skipReason: 'unspecified-version',
        },
        {
          depName: 'i',
          currentValue: '@foo/bar#v2.0.0',
          skipReason: 'unspecified-version',
        },
        {
          depName: 'j',
          currentValue: 'github:frank#v0.0.1',
          skipReason: 'unspecified-version',
        },
        {
          depName: 'k',
          currentValue: null,
          currentDigest: '49b5aca',
          datasource: 'github-tags',
          packageName: 'owner/k',
          sourceUrl: 'https://github.com/owner/k',
        },
        {
          depName: 'l',
          currentValue: null,
          currentDigest: 'abcdef0',
          datasource: 'github-tags',
          packageName: 'owner/l',
          sourceUrl: 'https://github.com/owner/l',
        },
        {
          depName: 'm',
          currentValue: 'v1.0.0',
          datasource: 'github-tags',
          packageName: 'owner/m',
          sourceUrl: 'https://github.com/owner/m',
        },
        {
          depName: 'n',
          currentValue: 'v2.0.0',
          datasource: 'github-tags',
          packageName: 'owner/n',
          sourceUrl: 'https://github.com/owner/n',
        },
        {
          depName: 'o',
          currentValue: 'v2.0.0',
          datasource: 'github-tags',
          packageName: 'owner/o',
          sourceUrl: 'https://github.com/owner/o',
        },
        {
          depName: 'p',
          currentValue: 'v2.0.0',
          datasource: 'github-tags',
          packageName: 'Owner/P',
          sourceUrl: 'https://github.com/Owner/P',
        },
        {
          depName: 'q',
          currentValue: '1.1.0',
          datasource: 'github-tags',
          packageName: 'owner/q',
          sourceUrl: 'https://github.com/owner/q',
        },
        {
          depName: 'r',
          currentValue: '^1.0.0',
          datasource: 'github-tags',
          packageName: 'owner/r',
          sourceUrl: 'https://github.com/owner/r',
        },
        {
          depName: 's',
          currentValue: 'v1.0.0',
          datasource: 'github-tags',
          packageName: 'owner/repo.with.dots',
          sourceUrl: 'https://github.com/owner/repo.with.dots',
        },
        {
          depName: 't',
          currentValue: 'v1.0.0',
          datasource: 'github-tags',
          packageName: 'owner/repo.with.dots',
          sourceUrl: 'https://github.com/owner/repo.with.dots',
        },
      ]);
    });

    it('does not set registryUrls for non-npmjs', async () => {
      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === '.yarnrc.yml') {
          return Promise.resolve(
            'npmRegistryServer: https://registry.example.com',
          );
        }
        return Promise.resolve(null);
      });
      const pJson = {
        dependencies: {
          a: 'github:owner/a#v1.1.0',
        },
        engines: {
          node: '8.9.2',
        },
        volta: {
          yarn: '3.2.4',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            depName: 'a',
            currentValue: 'v1.1.0',
            datasource: 'github-tags',
            sourceUrl: 'https://github.com/owner/a',
          },
          {
            commitMessageTopic: 'Node.js',
            currentValue: '8.9.2',
            datasource: 'node-version',
            depName: 'node',
            depType: 'engines',
            prettyDepType: 'engine',
          },
          {
            commitMessageTopic: 'Yarn',
            currentValue: '3.2.4',
            datasource: 'npm',
            depName: 'yarn',
            depType: 'volta',
            prettyDepType: 'volta',
            packageName: '@yarnpkg/cli-dist',
          },
        ],
      });
    });

    it('extracts npm package alias', async () => {
      fs.readLocalFile.mockImplementation((fileName: string): Promise<any> => {
        if (fileName === 'package-lock.json') {
          return Promise.resolve('{}');
        }
        return Promise.resolve(null);
      });
      const pJson = {
        dependencies: {
          a: 'npm:foo@1',
          b: 'npm:@foo/bar@1.2.3',
          c: 'npm:^1.2.3',
          d: 'npm:1.2.3',
          e: 'npm:1.x.x',
          f: 'npm:foo',
          g: 'npm:@foo/@bar/@1.2.3',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );

      expect(logger.debug).toHaveBeenCalledWith(
        'Invalid npm package alias for dependency: "g":"npm:@foo/@bar/@1.2.3"',
      );
      expect(res?.deps).toMatchObject([
        { depName: 'a', currentValue: '1', packageName: 'foo' },
        { depName: 'b', currentValue: '1.2.3', packageName: '@foo/bar' },
        { depName: 'c', currentValue: '^1.2.3', packageName: 'c' },
        { depName: 'd', currentValue: '1.2.3', packageName: 'd' },
        { depName: 'e', currentValue: '1.x.x', packageName: 'e' },
        {
          depName: 'f',
          currentValue: 'foo',
          packageName: 'f',
          skipReason: 'unspecified-version',
        },
        {
          depName: 'g',
          currentValue: 'npm:@foo/@bar/@1.2.3',
          skipReason: 'unspecified-version',
        },
      ]);
    });

    it('sets skipInstalls false if Yarn zero-install is used', async () => {
      fs.findLocalSiblingOrParent.mockImplementation(
        (packageFile, otherFile): Promise<string | null> => {
          if (packageFile === 'package.json' && otherFile === '.yarnrc.yml') {
            return Promise.resolve('.yarnrc.yml');
          }
          return Promise.resolve(null);
        },
      );

      fs.readLocalFile.mockImplementation((fileName): Promise<any> => {
        if (fileName === 'yarn.lock') {
          return Promise.resolve('# yarn.lock');
        }
        if (fileName === '.yarnrc.yml') {
          return Promise.resolve('pnpEnableInlining: false');
        }
        return Promise.resolve(null);
      });
      fs.localPathExists.mockResolvedValueOnce(true);
      const res = await npmExtract.extractPackageFile(
        input01Content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        managerData: { yarnZeroInstall: true },
        skipInstalls: false,
      });
    });

    it('extracts packageManager', async () => {
      const pJson = {
        packageManager: 'yarn@3.0.0',
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            commitMessageTopic: 'Yarn',
            currentValue: '3.0.0',
            datasource: 'npm',
            depName: 'yarn',
            depType: 'packageManager',
            prettyDepType: 'packageManager',
          },
        ],
        extractedConstraints: { yarn: '3.0.0' },
        managerData: { hasPackageManager: true },
      });
    });

    it('extracts bun packageManager', async () => {
      const pJson = {
        packageManager: 'bun@1.4.0',
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        extractedConstraints: { bun: '1.4.0' },
        deps: [
          {
            commitMessageTopic: 'Bun',
            currentValue: '1.4.0',
            datasource: 'npm',
            depName: 'bun',
            depType: 'packageManager',
            prettyDepType: 'packageManager',
          },
        ],
        managerData: {
          hasPackageManager: true,
        },
      });
    });

    it('sets hasPackageManager to true when devEngines detected in package file', async () => {
      const pJson = {
        devEngines: {
          packageManager: {
            name: 'yarn',
            version: '3.0.0',
          },
        },
        dependencies: {
          express: '2.0.0',
        },
      };
      const pJsonStr = JSON.stringify(pJson);
      const res = await npmExtract.extractPackageFile(
        pJsonStr,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'express',
            depType: 'dependencies',
            prettyDepType: 'dependency',
          },
          {
            currentValue: '3.0.0',
            datasource: 'npm',
            depName: 'yarn',
            depType: 'devEngines.packageManager',
            prettyDepType: 'devEngines.packageManager',
          },
        ],
        managerData: {
          hasPackageManager: true,
        },
      });
    });

    it.each([false, true])(
      'extracts devEngines constraints with array form: %s',
      async (arrayForm) => {
        const runtime = { name: 'node', version: '22.11.0' };
        const packageManager = { name: 'pnpm', version: '9.0.0' };
        const content = JSON.stringify({
          engines: { node: '20.0.0', pnpm: '8.0.0' },
          packageManager: 'pnpm@8.15.5',
          devEngines: {
            runtime: arrayForm ? [runtime] : runtime,
            packageManager: arrayForm ? [packageManager] : packageManager,
          },
        });

        const res = await npmExtract.extractPackageFile(
          content,
          'package.json',
          defaultExtractConfig,
        );

        expect(res?.extractedConstraints).toEqual({
          node: '22.11.0',
          pnpm: '9.0.0',
        });
      },
    );

    it('extracts devEngines.runtime and devEngines.packageManager', async () => {
      const pJson = {
        devEngines: {
          runtime: { name: 'node', version: '22.11.0' },
          packageManager: { name: 'pnpm', version: '9.0.0', onFail: 'error' },
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            commitMessageTopic: 'Node.js',
            currentValue: '22.11.0',
            datasource: 'node-version',
            depName: 'node',
            depType: 'devEngines.runtime',
            prettyDepType: 'devEngines.runtime',
          },
          {
            commitMessageTopic: 'pnpm',
            currentValue: '9.0.0',
            datasource: 'npm',
            depName: 'pnpm',
            depType: 'devEngines.packageManager',
            prettyDepType: 'devEngines.packageManager',
          },
        ],
      });
    });

    it('extracts Bun and Deno from devEngines.runtime', async () => {
      const pJson = {
        devEngines: {
          runtime: [
            { name: 'node', version: '24.7.0' },
            { name: 'bun', version: '1.2.0' },
            { name: 'deno', version: '2.4.0' },
          ],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        {
          currentValue: '24.7.0',
          datasource: 'node-version',
          depName: 'node',
          depType: 'devEngines.runtime',
          managerData: { devEnginesIndex: 0 },
        },
        {
          commitMessageTopic: 'Bun',
          currentValue: '1.2.0',
          datasource: 'npm',
          depName: 'bun',
          depType: 'devEngines.runtime',
          managerData: { devEnginesIndex: 1 },
        },
        {
          commitMessageTopic: 'Deno',
          currentValue: '2.4.0',
          datasource: 'npm',
          depName: 'deno',
          depType: 'devEngines.runtime',
          managerData: { devEnginesIndex: 2 },
        },
      ]);
    });

    it('sets hasPackageManager when devEngines.packageManager is an array', async () => {
      const pJson = {
        devEngines: {
          packageManager: [{ name: 'pnpm', version: '9.0.0' }],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.managerData?.hasPackageManager).toBe(true);
    });

    it('does not set hasPackageManager when devEngines.packageManager array has only invalid items', async () => {
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: [null, {}],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.managerData?.hasPackageManager).toBe(false);
    });

    it('sets hasPackageManager for devEngines.packageManager array items with stray keys (mirrors single-object semantics)', async () => {
      // `isNonEmptyObject` is true for any object with at least one key, so
      // a single `{ foo: 'bar' }` already returns true. The array branch
      // mirrors that semantic — the actual extract step still filters items
      // lacking `name`/`version`.
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: [{ foo: 'bar' }],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.managerData?.hasPackageManager).toBe(true);
      expect(res?.deps).toEqual([]);
    });

    it('does not set hasPackageManager when devEngines.packageManager is an empty array', async () => {
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: [],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.managerData?.hasPackageManager).toBe(false);
    });

    it('extracts devEngines.packageManager array form', async () => {
      const pJson = {
        devEngines: {
          packageManager: [
            { name: 'pnpm', version: '9.0.0' },
            { name: 'yarn', version: '4.5.0' },
          ],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        {
          currentValue: '9.0.0',
          datasource: 'npm',
          depName: 'pnpm',
          depType: 'devEngines.packageManager',
          managerData: { devEnginesIndex: 0 },
        },
        {
          currentValue: '4.5.0',
          datasource: 'npm',
          depName: 'yarn',
          depType: 'devEngines.packageManager',
          packageName: '@yarnpkg/cli-dist',
          managerData: { devEnginesIndex: 1 },
        },
      ]);
    });

    it('skips devEngines items without name', async () => {
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: { version: '9.0.0' },
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toEqual([]);
    });

    it('skips malformed and version-less devEngines array items', async () => {
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: [
            null,
            { name: 'pnpm', version: '9.0.0' },
            { name: 'yarn' },
          ],
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toMatchObject([
        {
          currentValue: '9.0.0',
          depName: 'pnpm',
          depType: 'devEngines.packageManager',
          managerData: { devEnginesIndex: 1 },
        },
      ]);
    });

    it('skips devEngines items without version', async () => {
      const pJson = {
        name: 'demo',
        devEngines: {
          packageManager: { name: 'pnpm' },
        },
      };
      const res = await npmExtract.extractPackageFile(
        JSON.stringify(pJson),
        'package.json',
        defaultExtractConfig,
      );
      expect(res?.deps).toEqual([]);
    });

    it('extracts dependencies from overrides', async () => {
      const content = codeBlock`
        {
                "devDependencies": {
                  "@types/react": "18.0.5"
                },
                "overrides": {
                  "node": "8.9.2",
                  "@types/react": "18.0.5",
                  "baz": {
                    "node": "8.9.2",
                    "bar": {
                      "foo": "1.0.0"
                    }
                  },
                  "foo2": {
                    ".": "1.0.0",
                    "bar2": "1.0.0"
                  },
                  "emptyObject":{}
                }
              }
      `;
      const res = await npmExtract.extractPackageFile(
        content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            depType: 'devDependencies',
            depName: '@types/react',
            currentValue: '18.0.5',
            datasource: 'npm',
            prettyDepType: 'devDependency',
          },
          {
            depType: 'overrides',
            depName: 'node',
            currentValue: '8.9.2',
            datasource: 'npm',
            commitMessageTopic: 'Node.js',
            prettyDepType: 'overrides',
          },
          {
            depType: 'overrides',
            depName: '@types/react',
            currentValue: '18.0.5',
            datasource: 'npm',
            prettyDepType: 'overrides',
          },
          {
            depName: 'node',
            managerData: { parents: ['baz'] },
            commitMessageTopic: 'Node.js',
            currentValue: '8.9.2',
            datasource: 'npm',
          },
          {
            depName: 'foo',
            managerData: { parents: ['baz', 'bar'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
          {
            depName: 'foo2',
            managerData: { parents: ['foo2'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
          {
            depName: 'bar2',
            managerData: { parents: ['foo2'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
        ],
      });
    });

    it('extracts dependencies from pnpm.overrides', async () => {
      const content = codeBlock`
        {
                "devDependencies": {
                  "@types/react": "18.0.5"
                },
                "pnpm": {
                  "overrides": {
                    "node": "8.9.2",
                    "@types/react": "18.0.5",
                    "baz": {
                      "node": "8.9.2",
                      "bar": {
                        "foo": "1.0.0"
                      }
                    },
                    "foo2": {
                      ".": "1.0.0",
                      "bar2": "1.0.0"
                    },
                    "emptyObject":{}
                  }
                }
              }
      `;
      const res = await npmExtract.extractPackageFile(
        content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            depType: 'devDependencies',
            depName: '@types/react',
            currentValue: '18.0.5',
            datasource: 'npm',
            prettyDepType: 'devDependency',
          },
          {
            depType: 'pnpm.overrides',
            depName: 'node',
            currentValue: '8.9.2',
            datasource: 'npm',
            commitMessageTopic: 'Node.js',
            prettyDepType: 'overrides',
          },
          {
            depType: 'pnpm.overrides',
            depName: '@types/react',
            currentValue: '18.0.5',
            datasource: 'npm',
            prettyDepType: 'overrides',
          },
          {
            depName: 'node',
            managerData: { parents: ['baz'] },
            commitMessageTopic: 'Node.js',
            currentValue: '8.9.2',
            datasource: 'npm',
          },
          {
            depName: 'foo',
            managerData: { parents: ['baz', 'bar'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
          {
            depName: 'foo2',
            managerData: { parents: ['foo2'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
          {
            depName: 'bar2',
            managerData: { parents: ['foo2'] },
            currentValue: '1.0.0',
            datasource: 'npm',
          },
        ],
      });
    });

    it('extracts dependencies from pnpm.overrides, with version ranges in flat syntax', async () => {
      const content = codeBlock`{
        "pnpm": {
          "overrides": {
            "foo>bar": "2.0.0",
            "foo@1.0.0": "2.0.0",
            "foo@>1.0.0": "2.0.0",
            "foo@>=1.0.0": "2.0.0",
            "foo@1.0.0>bar": "2.0.0",
            "foo@>1.0.0>bar": "2.0.0",
            "foo@>=1.0.0 <2.0.0": ">=2.0.0"
          }
        }
      }`;
      const res = await npmExtract.extractPackageFile(
        content,
        'package.json',
        defaultExtractConfig,
      );
      expect(res).toMatchObject({
        deps: [
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo>bar',
            depType: 'pnpm.overrides',
            packageName: 'bar',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo@1.0.0',
            depType: 'pnpm.overrides',
            packageName: 'foo',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo@>1.0.0',
            depType: 'pnpm.overrides',
            packageName: 'foo',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo@>=1.0.0',
            depType: 'pnpm.overrides',
            packageName: 'foo',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo@1.0.0>bar',
            depType: 'pnpm.overrides',
            packageName: 'bar',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '2.0.0',
            datasource: 'npm',
            depName: 'foo@>1.0.0>bar',
            depType: 'pnpm.overrides',
            packageName: 'bar',
            prettyDepType: 'overrides',
          },
          {
            currentValue: '>=2.0.0',
            datasource: 'npm',
            depName: 'foo@>=1.0.0 <2.0.0',
            depType: 'pnpm.overrides',
            packageName: 'foo',
            prettyDepType: 'overrides',
          },
        ],
      });
    });
  });

  describe('.extractAllPackageFiles()', () => {
    it('runs', async () => {
      fs.readLocalFile.mockResolvedValueOnce(input02Content);
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'package.json',
        'invalid.json',
      ]);
      expect(res).toEqual([
        {
          deps: [
            {
              currentValue: '7.0.0',
              datasource: 'npm',
              depName: '@babel/core',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
            {
              currentValue: '1.21.0',
              datasource: 'npm',
              depName: 'config',
              depType: 'dependencies',
              prettyDepType: 'dependency',
            },
            {
              currentValue: '0.7.0',
              datasource: 'npm',
              depName: 'express>cookie',
              packageName: 'cookie',
              depType: 'pnpm.overrides',
              prettyDepType: 'overrides',
            },
          ],
          extractedConstraints: {},
          managerData: {
            hasPackageManager: false,
            npmLock: undefined,
            packageJsonName: 'renovate',
            pnpmLockFile: undefined,
            workspacesPackages: undefined,
            yarnLock: undefined,
            yarnZeroInstall: false,
          },
          packageFile: 'package.json',
          packageFileVersion: '1.0.0',
          skipInstalls: true,
        },
      ]);
    });

    it('warns for invalid pnpm workspace yaml files', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        **:
      `);
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(
        {
          packageFile: 'pnpm-workspace.yaml',
          err: expect.any(Error),
        },
        'Failed to parse pnpm-workspace.yaml file',
      );
    });

    it('parses empty pnpm workspace yaml files', async () => {
      fs.readLocalFile.mockResolvedValueOnce('');
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([]);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('extracts pnpm workspace yaml files', async () => {
      fs.readLocalFile.mockResolvedValueOnce(codeBlock`
        packages:
          - pkg-a

        catalog:
          is-positive: 1.0.0
      `);
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'is-positive',
              depType: 'pnpm.catalog.default',
              prettyDepType: 'pnpm.catalog.default',
            },
          ],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'pnpm-workspace.yaml',
        },
      ]);
    });

    it('extracts catalogs from pnpm include files', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            packages:
              - pkg-a

            include:
              ./config/catalog.yaml: [catalog]
              '@acme/pnpm-policy': [minimumReleaseAge]

            catalogs:
              react18:
                react: ^18.0.0
          `);
        }
        if (fileName === 'config/catalog.yaml') {
          return Promise.resolve('catalog:\n  is-positive: 1.0.0\n');
        }
        return Promise.resolve(null);
      });
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([
        {
          deps: [
            {
              currentValue: '^18.0.0',
              datasource: 'npm',
              depName: 'react',
              depType: 'pnpm.catalog.react18',
              prettyDepType: 'pnpm.catalog.react18',
            },
          ],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'pnpm-workspace.yaml',
        },
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'is-positive',
              depType: 'pnpm.catalog.default',
              prettyDepType: 'pnpm.catalog.default',
            },
          ],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'config/catalog.yaml',
        },
      ]);
    });

    it('associates the lock file of the root workspace with include files', async () => {
      fs.getSiblingFileName.mockReturnValue('pnpm-lock.yaml');
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            include:
              ./config/catalog.yaml: [catalog]

            catalogs:
              react18:
                react: ^18.0.0
          `);
        }
        if (fileName === 'config/catalog.yaml') {
          return Promise.resolve('catalog:\n  is-positive: 1.0.0\n');
        }
        if (fileName === 'pnpm-lock.yaml') {
          return Promise.resolve('lockfileVersion: 9.0\n');
        }
        return Promise.resolve(null);
      });
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({
        packageFile: 'pnpm-workspace.yaml',
        managerData: { pnpmLockFile: 'pnpm-lock.yaml' },
      });
      expect(res[0].deps).toEqual([
        {
          currentValue: '^18.0.0',
          datasource: 'npm',
          depName: 'react',
          depType: 'pnpm.catalog.react18',
          prettyDepType: 'pnpm.catalog.react18',
        },
      ]);
      expect(res[1]).toMatchObject({
        packageFile: 'config/catalog.yaml',
        managerData: { pnpmLockFile: 'pnpm-lock.yaml' },
      });
      expect(res[1].deps).toEqual([
        {
          currentValue: '1.0.0',
          datasource: 'npm',
          depName: 'is-positive',
          depType: 'pnpm.catalog.default',
          prettyDepType: 'pnpm.catalog.default',
        },
      ]);
    });

    it('skips include files without catalogs or overrides', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            include:
              ./config/workspace.yaml: [packages]

            packages:
              - pkg-a
          `);
        }
        if (fileName === 'config/workspace.yaml') {
          return Promise.resolve("packages:\n  - 'packages/*'\n");
        }
        return Promise.resolve(null);
      });
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
      ]);
      expect(res).toHaveLength(1);
      expect(res[0].deps).toEqual([]);
    });

    it('skips an include file which is extracted as a workspace file itself', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            include:
              ./sub/pnpm-workspace.yaml: [catalog]
          `);
        }
        if (fileName === 'sub/pnpm-workspace.yaml') {
          return Promise.resolve('catalog:\n  is-positive: 1.0.0\n');
        }
        return Promise.resolve(null);
      });
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'sub/pnpm-workspace.yaml',
        'pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'is-positive',
              depType: 'pnpm.catalog.default',
              prettyDepType: 'pnpm.catalog.default',
            },
          ],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'sub/pnpm-workspace.yaml',
        },
        {
          deps: [],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'pnpm-workspace.yaml',
        },
      ]);
    });

    it('skips a workspace file which was already extracted as an include file', async () => {
      fs.readLocalFile.mockImplementation((fileName: string) => {
        if (fileName === 'pnpm-workspace.yaml') {
          return Promise.resolve(codeBlock`
            include:
              ./sub/pnpm-workspace.yaml: [catalog]
          `);
        }
        if (fileName === 'sub/pnpm-workspace.yaml') {
          return Promise.resolve('catalog:\n  is-positive: 1.0.0\n');
        }
        return Promise.resolve(null);
      });
      const res = await extractAllPackageFiles(defaultExtractConfig, [
        'pnpm-workspace.yaml',
        'sub/pnpm-workspace.yaml',
      ]);
      expect(res).toEqual([
        {
          deps: [],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'pnpm-workspace.yaml',
        },
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'is-positive',
              depType: 'pnpm.catalog.default',
              prettyDepType: 'pnpm.catalog.default',
            },
          ],
          managerData: {
            pnpmLockFile: undefined,
          },
          packageFile: 'sub/pnpm-workspace.yaml',
        },
      ]);
    });

    it('extracts yarnrc.yml and adds it as packageFile', async () => {
      const yarnrc = codeBlock`
        nodeLinker: node-modules

        catalog:
          is-positive: 1.0.0
      `;
      fs.readLocalFile.mockResolvedValueOnce(yarnrc);

      fs.readLocalFile.mockResolvedValueOnce(input02Content);

      const res = await extractAllPackageFiles(defaultExtractConfig, [
        '.yarnrc.yml',
      ]);

      expect(res).toEqual([
        {
          deps: [
            {
              currentValue: '1.0.0',
              datasource: 'npm',
              depName: 'is-positive',
              depType: 'yarn.catalog.default',
              prettyDepType: 'yarn.catalog.default',
            },
          ],
          managerData: {
            hasPackageManager: false,
          },
          packageFile: '.yarnrc.yml',
        },
      ]);
    });

    it('extracts yarnrc.yml and adds it as packageFile and packageManager to true', async () => {
      const input01PackageManager = codeBlock`
        {
          "name": "renovate",
          "description": "Client node modules for renovate",
          "version": "1.0.0",
          "author": "Rhys Arkins <rhys@keylocation.sg>",
          "bugs": "https://github.com/singapore/renovate/issues",
          "contributors": [
            {
              "name": "Rhys Arkins"
            }
          ],
          "packageManager": "yarn@3.0.0",
          "dependencies": {
              "autoprefixer": "6.5.0",
              "bower": "~1.6.0",
              "browserify": "13.1.0",
            "browserify-css": "0.9.2",
            "cheerio": "=0.22.0",
            "config": "1.21.0"
          },
          "devDependencies": {
            "enabled": false,
            "angular": "^1.5.8",
            "angular-touch": "1.5.8",
            "angular-sanitize":  "1.5.8",
            "@angular/core": "4.0.0-beta.1"
          },
          "resolutions": {
            "config": "1.21.0",
            "**/@angular/cli": "8.0.0",
            "**/angular": "1.33.0",
            "config/glob": "1.0.0"
          },
          "homepage": "https://keylocation.sg",
          "keywords": [
            "Key Location",
            "Singapore"
          ],
          "license": "MIT",
          "repository": {
            "type": "git",
            "url": "http://github.com/singapore/renovate.git"
          }
        }
      `;
      const yarnrc = codeBlock`
        nodeLinker: node-modules

        catalog:
          is-positive: 1.0.0
      `;

      fs.readLocalFile.mockResolvedValueOnce(yarnrc);
      fs.readLocalFile.mockResolvedValueOnce(input01PackageManager);

      const res = await extractAllPackageFiles(defaultExtractConfig, [
        '.yarnrc.yml',
      ]);

      expect(res[0]).toEqual({
        deps: [
          {
            currentValue: '1.0.0',
            datasource: 'npm',
            depName: 'is-positive',
            depType: 'yarn.catalog.default',
            prettyDepType: 'yarn.catalog.default',
          },
        ],
        managerData: {
          hasPackageManager: true,
        },
        packageFile: '.yarnrc.yml',
      });
    });

    it.each`
      packageManager
      ${{ name: 'yarn', version: '4.6.0' }}
      ${[{ name: 'yarn', version: '4.6.0' }]}
    `(
      'recognizes devEngines.packageManager for Yarn catalogs: $packageManager',
      async ({ packageManager }) => {
        fs.readLocalFile.mockResolvedValueOnce(
          'catalog:\n  is-positive: 1.0.0\n',
        );
        fs.readLocalFile.mockResolvedValueOnce(
          JSON.stringify({ devEngines: { packageManager } }),
        );

        const res = await extractAllPackageFiles(defaultExtractConfig, [
          '.yarnrc.yml',
        ]);

        expect(res[0]).toMatchObject({
          packageFile: '.yarnrc.yml',
          deps: [{ depName: 'is-positive', depType: 'yarn.catalog.default' }],
          managerData: { hasPackageManager: true },
        });
      },
    );

    it('extracts yarnrc.yml and adds it as packageFile and packageManager to false if no deps', async () => {
      const yarnrc = codeBlock`
        nodeLinker: node-modules

        catalog:
          is-positive: 1.0.0
      `;

      fs.readLocalFile.mockResolvedValueOnce(yarnrc);

      fs.readLocalFile.mockResolvedValueOnce(
        '{"name": "simulate deps to be null", brokenJsonHere: }',
      );

      const res = await extractAllPackageFiles(defaultExtractConfig, [
        '.yarnrc.yml',
      ]);

      expect(res[0]).toEqual({
        deps: [
          {
            currentValue: '1.0.0',
            datasource: 'npm',
            depName: 'is-positive',
            depType: 'yarn.catalog.default',
            prettyDepType: 'yarn.catalog.default',
          },
        ],
        managerData: {
          hasPackageManager: false,
        },
        packageFile: '.yarnrc.yml',
      });
    });
  });

  describe('.postExtract()', () => {
    it('runs', async () => {
      await expect(postExtract([], {})).resolves.not.toThrow();
    });

    it('adds the minimum release age of the merged .npmrc', async () => {
      const packageFiles: NpmrcPackageFile<NpmManagerData>[] = [
        {
          packageFile: 'package.json',
          deps: [],
          npmrc: 'min-release-age=3\n',
          managerData: { npmrcFileName: '.npmrc' },
        },
      ];

      await postExtract(packageFiles, {});

      expect(packageFiles[0]).toMatchObject({
        packageRules: [
          { matchDatasources: ['npm'], minimumReleaseAgeExtracted: '3 days' },
        ],
      });
    });
  });
});
