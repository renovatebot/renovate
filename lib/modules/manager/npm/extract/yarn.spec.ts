import { Fixtures } from '~test/fixtures.ts';
import { fs } from '~test/util.ts';
import {
  extractYarnCatalogs,
  getYarnLock,
  getYarnVersionFromLock,
  getZeroInstallPaths,
} from './yarn.ts';

vi.mock('../../../../util/fs/index.ts');

describe('modules/manager/npm/extract/yarn', () => {
  describe('.getZeroInstallPaths()', () => {
    it('normalizes the cache folder for prefix matching', () => {
      expect(getZeroInstallPaths('cacheFolder: .yarn')).toEqual([
        '.yarn/',
        '.pnp.cjs',
        '.pnp.js',
        '.pnp.loader.mjs',
      ]);
      expect(getZeroInstallPaths('cacheFolder: .yarn/cache/')).toEqual([
        '.yarn/cache/',
        '.pnp.cjs',
        '.pnp.js',
        '.pnp.loader.mjs',
      ]);
    });

    it('adds the pnp data file only when inlining is disabled', () => {
      const base = ['./.yarn/cache/', '.pnp.cjs', '.pnp.js', '.pnp.loader.mjs'];
      expect(getZeroInstallPaths('pnpEnableInlining: false')).toEqual([
        ...base,
        './.pnp.data.json',
      ]);
      expect(getZeroInstallPaths('pnpEnableInlining: "0"')).toEqual([
        ...base,
        './.pnp.data.json',
      ]);
      expect(
        getZeroInstallPaths(
          'pnpEnableInlining: 0\npnpDataPath: .yarn/pnp.json',
        ),
      ).toEqual([...base, '.yarn/pnp.json']);
      expect(getZeroInstallPaths('pnpEnableInlining: true')).toEqual(base);
      expect(getZeroInstallPaths('pnpEnableInlining: no')).toEqual(base);
      expect(getZeroInstallPaths('cacheFolder: .yarn')).not.toContain(
        './.pnp.data.json',
      );
    });
  });

  describe('.getYarnLock()', () => {
    it('parses descriptors and ranges of all kinds', async () => {
      fs.readLocalFile.mockResolvedValueOnce(
        [
          '__metadata:',
          '  version: 8',
          '  cacheKey: 10c0',
          '',
          '"@scope/pkg@npm:^1.0.0, @scope/pkg@npm:^1.1.0":',
          '  version: 1.1.0',
          '"alias@npm:real@^2.0.0":',
          '  version: 2.0.0',
          '"fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1":',
          '  version: 2.3.3',
          '"pkg-a@workspace:packages/a":',
          '  version: 0.0.0-use.local',
          '"pkg-b@https://example.com/b.tgz#abc123::hash=1":',
          '  version: 1.0.0',
          '"pkg-c@git@github.com:a/c.git#commit=abc":',
          '  version: 3.0.0',
          '"pkg-d@npm:%5E1.0.0":',
          '  version: 4.0.0',
          '"pkg-e@npm:a::b::c":',
          '  version: 5.0.0',
          '"pkg-f":',
          '  version: 6.0.0',
          '"pkg-g@x#a#b":',
          '  version: 7.0.0',
          '',
        ].join('\n'),
      );
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeFalse();
      expect(res.lockfileVersion).toBe(10);
      expect(res.lockedVersions).toEqual({
        '@scope/pkg@^1.0.0': '1.1.0',
        '@scope/pkg@^1.1.0': '1.1.0',
        'alias@real@^2.0.0': '2.0.0',
        'fsevents@optional!builtin<compat/fsevents>': '2.3.3',
        'pkg-a@packages/a': '0.0.0-use.local',
        'pkg-b@abc123': '1.0.0',
        'pkg-c@commit=abc': '3.0.0',
        'pkg-d@^1.0.0': '4.0.0',
        'pkg-e@a': '5.0.0',
        'pkg-f@unknown': '6.0.0',
        'pkg-g@a#b': '7.0.0',
      });
    });

    it('ignores invalid descriptors and ranges', async () => {
      fs.readLocalFile.mockResolvedValueOnce(
        [
          '"@@scope/pkg@^1.0.0":',
          '  version: 1.0.0',
          '"pkg-a@unknown":',
          '  version: 2.0.0',
          '"not/valid@^1.0.0":',
          '  version: 3.0.0',
          '"pkg-b@^1.0.0%E0%A4%A":',
          '  version: 4.0.0',
          '"pkg-c@^1.0.0#a\\nb":',
          '  version: 5.0.0',
          '"pkg-d@^1.0.0":',
          '  version: 6.0.0',
          '',
        ].join('\n'),
      );
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeTrue();
      expect(res.lockedVersions).toEqual({ 'pkg-d@^1.0.0': '6.0.0' });
    });

    it('returns empty if exception parsing', async () => {
      fs.readLocalFile.mockResolvedValueOnce('abcd');
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeTrue();
      expect(Object.keys(res.lockedVersions!)).toHaveLength(0);
    });

    it('extracts yarn 1', async () => {
      const plocktest1Lock = Fixtures.get('plocktest1/yarn.lock', '..');
      fs.readLocalFile.mockResolvedValueOnce(plocktest1Lock);
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeTrue();
      expect(res.lockfileVersion).toBeUndefined();
      expect(res.lockedVersions).toEqual({
        'ansi-styles@^3.2.1': '3.2.1',
        'chalk@^2.4.1': '2.4.1',
        'color-convert@^1.9.0': '1.9.1',
        'color-name@^1.1.1': '1.1.3',
        'escape-string-regexp@^1.0.5': '1.0.5',
        'has-flag@^3.0.0': '3.0.0',
        'supports-color@^5.3.0': '5.4.0',
      });
      expect(Object.keys(res.lockedVersions!)).toHaveLength(7);
    });

    it('extracts yarn 2', async () => {
      const plocktest1Lock = Fixtures.get('yarn2/yarn.lock', '..');
      fs.readLocalFile.mockResolvedValueOnce(plocktest1Lock);
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeFalse();
      expect(res.lockfileVersion).toBeNaN();
      expect(res.lockedVersions).toEqual({
        'ansi-styles@^3.2.1': '3.2.1',
        'chalk@^2.4.1': '2.4.2',
        'color-convert@^1.9.0': '1.9.3',
        'color-name@1.1.3': '1.1.3',
        'escape-string-regexp@^1.0.5': '1.0.5',
        'has-flag@^3.0.0': '3.0.0',
        'supports-color@^5.3.0': '5.5.0',
        'yarn2@.': '0.0.0-use.local',
      });
      expect(Object.keys(res.lockedVersions!)).toHaveLength(8);
    });

    it('extracts yarn 2 cache version', async () => {
      const plocktest1Lock = Fixtures.get('yarn2.2/yarn.lock', '..');
      fs.readLocalFile.mockResolvedValueOnce(plocktest1Lock);
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeFalse();
      expect(res.lockfileVersion).toBe(6);
      expect(res.lockedVersions).toEqual({
        '@babel/runtime@^7.11.2': '7.11.2',
        'ansi-styles@^3.2.1': '3.2.1',
        'chalk@^2.4.1': '2.4.2',
        'color-convert@^1.9.0': '1.9.3',
        'color-name@1.1.3': '1.1.3',
        'escape-string-regexp@^1.0.5': '1.0.5',
        'has-flag@^3.0.0': '3.0.0',
        'regenerator-runtime@^0.13.4': '0.13.7',
        'supports-color@^5.3.0': '5.5.0',
        'yarn2@.': '0.0.0-use.local',
      });
      expect(Object.keys(res.lockedVersions!)).toHaveLength(10);
    });

    it('ignores individual invalid entries', async () => {
      const invalidNameLock = Fixtures.get(
        'yarn1-invalid-name/yarn.lock',
        '..',
      );
      fs.readLocalFile.mockResolvedValueOnce(invalidNameLock);
      const res = await getYarnLock('package.json');
      expect(res.isYarn1).toBeTrue();
      expect(res.lockfileVersion).toBeUndefined();
      expect(Object.keys(res.lockedVersions!)).toHaveLength(14);
    });
  });

  it('getYarnVersionFromLock', () => {
    expect(getYarnVersionFromLock({ isYarn1: true })).toBe('^1.22.18');
    expect(
      getYarnVersionFromLock({ isYarn1: false, lockfileVersion: 12 }),
    ).toBe('>=4.0.0');
    expect(
      getYarnVersionFromLock({ isYarn1: false, lockfileVersion: 10 }),
    ).toBe('^4.0.0');
    expect(getYarnVersionFromLock({ isYarn1: false, lockfileVersion: 8 })).toBe(
      '^3.0.0',
    );
    expect(getYarnVersionFromLock({ isYarn1: false, lockfileVersion: 6 })).toBe(
      '^2.2.0',
    );
    expect(getYarnVersionFromLock({ isYarn1: false, lockfileVersion: 3 })).toBe(
      '^2.0.0',
    );
  });

  describe('.extractYarnCatalogs()', () => {
    it('handles empty catalog entries', async () => {
      await expect(
        extractYarnCatalogs({}, 'package.json', false),
      ).resolves.toMatchObject({
        deps: [],
      });
    });

    it('parses valid .yarnrc.yml file', async () => {
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.getSiblingFileName.mockReturnValueOnce('yarn.lock');
      await expect(
        extractYarnCatalogs(
          {
            catalog: {
              react: '18.3.0',
            },
            catalogs: {
              react17: {
                react: '17.0.2',
              },
            },
          },
          'package.json',
          true,
        ),
      ).resolves.toMatchObject({
        deps: [
          {
            currentValue: '18.3.0',
            datasource: 'npm',
            depName: 'react',
            depType: 'yarn.catalog.default',
            prettyDepType: 'yarn.catalog.default',
          },
          {
            currentValue: '17.0.2',
            datasource: 'npm',
            depName: 'react',
            depType: 'yarn.catalog.react17',
            prettyDepType: 'yarn.catalog.react17',
          },
        ],
        managerData: {
          yarnLock: 'yarn.lock',
          hasPackageManager: true,
        },
      });
    });

    it('finds relevant lockfile', async () => {
      fs.localPathExists.mockResolvedValueOnce(true);
      fs.getSiblingFileName.mockReturnValueOnce('yarn.lock');
      await expect(
        extractYarnCatalogs(
          {
            catalog: {
              react: '18.3.1',
            },
          },
          'package.json',
          false,
        ),
      ).resolves.toMatchObject({
        managerData: {
          yarnLock: 'yarn.lock',
          hasPackageManager: false,
        },
      });
    });
  });
});
