import { logger } from '~test/util.ts';
import type { Release } from '../../../../modules/datasource/types.ts';
import type { LookupUpdate } from '../../../../modules/manager/types.ts';
import * as allVersioning from '../../../../modules/versioning/index.ts';
import type {
  NewValueConfig,
  VersioningApi,
} from '../../../../modules/versioning/types.ts';
import { generateUpdate, removeRepeatedClauses } from './generate.ts';
import type { LookupUpdateConfig } from './types.ts';

const versioning = allVersioning.get('semver');

const config: LookupUpdateConfig = {
  datasource: 'npm',
  packageName: 'some-dep',
  currentValue: '1.0.0',
  versioning: 'semver',
  rangeStrategy: 'replace',
};

const allVersions = new Set(['1.0.0', '1.1.0']);

function release(overrides: Partial<Release> = {}): Release {
  return { version: '1.1.0', ...overrides };
}

describe('workers/repository/process/lookup/generate', () => {
  describe('generateUpdate()', () => {
    it('copies checksumUrl, downloadUrl and newDigest from the release', async () => {
      const res = await generateUpdate(
        config,
        '1.0.0',
        versioning,
        'replace',
        '1.0.0',
        'non-major',
        release({
          checksumUrl: 'https://example.com/some-dep-1.1.0.tgz.sha256',
          downloadUrl: 'https://example.com/some-dep-1.1.0.tgz',
          newDigest: 'sha512-abc',
        }),
        allVersions,
      );

      expect(res).toMatchObject({
        checksumUrl: 'https://example.com/some-dep-1.1.0.tgz.sha256',
        downloadUrl: 'https://example.com/some-dep-1.1.0.tgz',
        newDigest: 'sha512-abc',
        newValue: '1.1.0',
        newVersion: '1.1.0',
      });
    });

    it('omits checksumUrl, downloadUrl and newDigest when the release has none', async () => {
      const res = await generateUpdate(
        config,
        '1.0.0',
        versioning,
        'replace',
        '1.0.0',
        'non-major',
        release(),
        allVersions,
      );

      expect(res).not.toHaveProperty('checksumUrl');
      expect(res).not.toHaveProperty('downloadUrl');
      expect(res).not.toHaveProperty('newDigest');
    });

    it('falls back to the current value when getNewValue throws', async () => {
      const throwingVersioning = {
        ...versioning,
        getNewValue: (): string => {
          throw new Error('getNewValue error');
        },
      };

      const res = await generateUpdate(
        config,
        '^1.0.0',
        throwingVersioning,
        'replace',
        '1.0.0',
        'non-major',
        release(),
        allVersions,
      );

      expect(res.newValue).toBe('^1.0.0');
    });

    it('keeps the update-lockfile value for a vulnerability alert when bump has none', async () => {
      const npmVersioning = allVersioning.get('npm');
      const noBumpVersioning = {
        ...npmVersioning,
        getNewValue: (newValueConfig: NewValueConfig): string | null =>
          newValueConfig.rangeStrategy === 'bump'
            ? null
            : npmVersioning.getNewValue(newValueConfig),
      };

      const res = await generateUpdate(
        { ...config, isVulnerabilityAlert: true },
        '^1.0.0',
        noBumpVersioning,
        'update-lockfile',
        '1.0.0',
        'major',
        release({ version: '2.0.1' }),
        allVersions,
      );

      expect(res.newValue).toBe('^2.0.0');
    });

    it('keeps the update-lockfile value for a vulnerability alert when bump throws', async () => {
      const npmVersioning = allVersioning.get('npm');
      const throwingBumpVersioning = {
        ...npmVersioning,
        getNewValue: (newValueConfig: NewValueConfig): string | null => {
          if (newValueConfig.rangeStrategy === 'bump') {
            throw new Error('getNewValue error');
          }
          return npmVersioning.getNewValue(newValueConfig);
        },
      };

      const res = await generateUpdate(
        { ...config, isVulnerabilityAlert: true },
        '^1.0.0',
        throwingBumpVersioning,
        'update-lockfile',
        '1.0.0',
        'major',
        release({ version: '2.0.1' }),
        allVersions,
      );

      expect(res.newValue).toBe('^2.0.0');
      expect(res.isLockfileUpdate).toBeUndefined();
      expect(logger.logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ newVersion: '2.0.1' }),
        'Could not bump the range for a vulnerability fix',
      );
    });

    describe('vulnerability fix outside the current range', () => {
      const vulnerableVersions = new Set([
        '2.0.0',
        '2.5.0',
        '3.0.0',
        '3.2.0',
        '3.2.4',
        '3.5.0',
        '3.9.9',
        '4.0.0',
        '4.0.5',
        '4.1.0',
        '4.1.10',
        '4.1.11',
        '4.1.12',
        '4.2.0',
        '5.0.0',
      ]);

      function generateFix(
        versioningApi: VersioningApi,
        currentValue: string,
        currentVersion: string,
        newVersion: string,
        versions = vulnerableVersions,
      ): Promise<LookupUpdate> {
        return generateUpdate(
          { ...config, isVulnerabilityAlert: true },
          currentValue,
          versioningApi,
          'update-lockfile',
          currentVersion,
          'major',
          release({ version: newVersion }),
          versions,
        );
      }

      const twoBumpsVersioning: VersioningApi = {
        ...allVersioning.get('npm'),
        getNewValue: (newValueConfig: NewValueConfig): string | null =>
          newValueConfig.rangeStrategy === 'bump' &&
          newValueConfig.currentValue === '^3.2.4'
            ? '>=4.1.11 <5'
            : allVersioning.get('npm').getNewValue(newValueConfig),
      };

      it.each`
        versioningId   | currentValue               | currentVersion | newVersion  | newValue
        ${'npm'}       | ${'^3.2.4'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'npm'}       | ${'~3.2.4'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.1.11'}
        ${'npm'}       | ${'>=3.0.0 <4.0.0'}        | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11 <5.0.0'}
        ${'npm'}       | ${'^2.0.0 || ^3.0.0'}      | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'npm'}       | ${'^3.2.4'}                | ${'3.2.4'}     | ${'4.2.0'}  | ${'^4.2.0'}
        ${'composer'}  | ${'^3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'composer'}  | ${'~3.2.4'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.1.11'}
        ${'composer'}  | ${'>=3.0 <4.0'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11 <4.2'}
        ${'composer'}  | ${'^2.0 || ^3.0'}          | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'composer'}  | ${'^3.0 || ^5.0'}          | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'cargo'}     | ${'3.2'}                   | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.11'}
        ${'cargo'}     | ${'^3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'cargo'}     | ${'~3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.1.11'}
        ${'cargo'}     | ${'>=3.2, <4'}             | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11, <5'}
        ${'poetry'}    | ${'^3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
        ${'poetry'}    | ${'~3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.1.11'}
        ${'poetry'}    | ${'>=3.2,<4'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11, <5'}
        ${'pep440'}    | ${'>=3.2,<4'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11,<5'}
        ${'pep440'}    | ${'>=3.2,!=3.5.0,<4'}      | ${'3.2.4'}     | ${'4.1.11'} | ${'>=4.1.11,!=3.5.0,<5'}
        ${'ruby'}      | ${'~> 3.2'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1, >= 4.1.11'}
        ${'ruby'}      | ${'~> 3.2.4'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1.11'}
        ${'ruby'}      | ${'>= 3.2, < 4'}           | ${'3.2.4'}     | ${'4.1.11'} | ${'>= 4.1.11, < 5'}
        ${'ruby'}      | ${'~> 3.2, != 3.5.0'}      | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1, >= 4.1.11'}
        ${'ruby'}      | ${'>= 3.2, < 4, != 3.5.0'} | ${'3.2.4'}     | ${'4.1.11'} | ${'>= 4.1.11, < 5'}
        ${'hashicorp'} | ${'>= 3.2, < 4.0'}         | ${'3.2.4'}     | ${'4.1.11'} | ${'>= 4.1.11, < 4.2'}
        ${'hashicorp'} | ${'~> 3.2'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1'}
        ${'hashicorp'} | ${'~> 3.2.4'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1.11'}
        ${'hex'}       | ${'~> 3.2'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1'}
        ${'hex'}       | ${'~> 3.2.4'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'~> 4.1.11'}
        ${'hex'}       | ${'>= 3.2.0 and < 4.0.0'}  | ${'3.2.4'}     | ${'4.1.11'} | ${'>= 4.1.11 and < 5.0.0'}
        ${'julia'}     | ${'3.2'}                   | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.11'}
        ${'julia'}     | ${'~3.2'}                  | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.1.11'}
        ${'node'}      | ${'^3.2.4'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'^4.1.11'}
      `(
        'bumps $versioningId $currentValue to $newValue for a fix in $newVersion',
        async ({
          versioningId,
          currentValue,
          currentVersion,
          newVersion,
          newValue,
        }) => {
          const res = await generateFix(
            allVersioning.get(versioningId),
            currentValue,
            currentVersion,
            newVersion,
          );

          expect(res.newValue).toBe(newValue);
          expect(res.isLockfileUpdate).toBeUndefined();
        },
      );

      it.each`
        versioningId  | currentValue          | currentVersion | newVersion  | newValue               | reason
        ${'npm'}      | ${'3.x'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'4.x'}               | ${'the bump is an exact pin'}
        ${'npm'}      | ${'3'}                | ${'3.2.4'}     | ${'4.1.11'} | ${'4'}                 | ${'the bump is an exact pin'}
        ${'npm'}      | ${'3.2.x'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.x'}             | ${'the bump is an exact pin'}
        ${'npm'}      | ${'3.0.0 - 3.9.9'}    | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1'}               | ${'the bump allows only the fix'}
        ${'npm'}      | ${'1.x || 2.x'}       | ${'2.5.0'}     | ${'4.1.11'} | ${'4.x'}               | ${'the bump allows only the fix'}
        ${'composer'} | ${'3.*'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'4.*'}               | ${'the bump is an exact pin'}
        ${'poetry'}   | ${'3.*'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'4.*'}               | ${'the bump is an exact pin'}
        ${'node'}     | ${'3.x'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'4.x'}               | ${'the bump is an exact pin'}
        ${'hex'}      | ${'3.*'}              | ${'3.2.4'}     | ${'4.1.11'} | ${'4.*'}               | ${'the bump is an exact pin'}
        ${'npm'}      | ${'>= 3.0.0 3.x'}     | ${'3.2.4'}     | ${'4.1.11'} | ${'4.x'}               | ${'the bump is an exact pin'}
        ${'npm'}      | ${'<= 3.9.9 || 3.x'}  | ${'3.2.4'}     | ${'4.1.11'} | ${'4.x'}               | ${'the bump is an exact pin'}
        ${'composer'} | ${'>= 3.0 3.*'}       | ${'3.2.4'}     | ${'4.1.11'} | ${'4.*'}               | ${'the bump is an exact pin'}
        ${'npm'}      | ${'3.2.4'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.11'}            | ${'both are the same exact pin'}
        ${'cargo'}    | ${'=3.2.4'}           | ${'3.2.4'}     | ${'4.1.11'} | ${'=4.1.11'}           | ${'both are the same exact pin'}
        ${'npm'}      | ${'<4'}               | ${'3.2.4'}     | ${'4.1.11'} | ${'<5'}                | ${'the bump does not allow the fix'}
        ${'poetry'}   | ${'~=3.2'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.11'}            | ${'the bump does not allow the fix'}
        ${'cargo'}    | ${'3.2.*'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.*'}             | ${'the bump allows 4.2.0'}
        ${'julia'}    | ${'3.2.*'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'4.1.*'}             | ${'the bump allows 4.2.0'}
        ${'composer'} | ${'~3.2'}             | ${'3.2.4'}     | ${'4.1.11'} | ${'~4.0'}              | ${'the bump excludes the later 4.2.0'}
        ${'npm'}      | ${'^3.2.4'}           | ${'3.2.4'}     | ${'4.0.0'}  | ${'^4.0.0'}            | ${'the bump excludes no older version'}
        ${'npm'}      | ${'^3.2.4'}           | ${'3.2.4'}     | ${'5.0.0'}  | ${'^5.0.0'}            | ${'the bump excludes no older version'}
        ${'pep440'}   | ${'~=3.2'}            | ${'3.2.4'}     | ${'4.1.11'} | ${'~=4.1'}             | ${'the bump excludes no older version'}
        ${'ruby'}     | ${'~> 2.0, >= 2.5.0'} | ${'2.5.0'}     | ${'4.1.11'} | ${'~> 4.0, >= 4.1.11'} | ${'the bump excludes no older version'}
      `(
        'keeps $newValue for $versioningId $currentValue and a fix in $newVersion when $reason',
        async ({
          versioningId,
          currentValue,
          currentVersion,
          newVersion,
          newValue,
        }) => {
          const res = await generateFix(
            allVersioning.get(versioningId),
            currentValue,
            currentVersion,
            newVersion,
          );

          expect(res.newValue).toBe(newValue);
          expect(res.isLockfileUpdate).toBeUndefined();
        },
      );

      it.each`
        versioningId  | currentValue | newVersion
        ${'npm'}      | ${'^3.2.4'}  | ${'3.5.0'}
        ${'npm'}      | ${'*'}       | ${'4.1.11'}
        ${'composer'} | ${'^3.2'}    | ${'3.5.0'}
        ${'cargo'}    | ${'3.2'}     | ${'3.5.0'}
        ${'ruby'}     | ${'~> 3.2'}  | ${'3.5.0'}
      `(
        'updates only the lockfile for $versioningId $currentValue and a fix in $newVersion',
        async ({ versioningId, currentValue, newVersion }) => {
          const res = await generateFix(
            allVersioning.get(versioningId),
            currentValue,
            '3.2.4',
            newVersion,
          );

          expect(res.newValue).toBe(currentValue);
          expect(res.isLockfileUpdate).toBeTrue();
        },
      );

      it.each`
        versioningId  | currentValue      | newValue
        ${'npm'}      | ${'^3.2.4'}       | ${'^4.1.11'}
        ${'npm'}      | ${'~3.2.4'}       | ${'~4.1.11'}
        ${'composer'} | ${'~3.2'}         | ${'~4.0'}
        ${'composer'} | ${'~3.2 || ~3.5'} | ${'~4.0'}
        ${'cargo'}    | ${'3.2.*'}        | ${'4.1.*'}
        ${'hex'}      | ${'~> 3.2'}       | ${'~> 4.1'}
        ${'julia'}    | ${'3.2'}          | ${'4.1.11'}
      `(
        'uses $newValue for $versioningId $currentValue when the fix is the newest release',
        async ({ versioningId, currentValue, newValue }) => {
          const res = await generateFix(
            allVersioning.get(versioningId),
            currentValue,
            '3.2.4',
            '4.1.11',
            new Set([
              '2.0.0',
              '2.5.0',
              '3.0.0',
              '3.2.0',
              '3.2.4',
              '3.5.0',
              '3.9.9',
              '4.0.0',
              '4.0.5',
              '4.1.0',
              '4.1.10',
              '4.1.11',
            ]),
          );

          expect(res.newValue).toBe(newValue);
        },
      );

      it.each`
        versioningId | currentValue | newVersion | versions
        ${'loose'}   | ${'4'}       | ${'5'}     | ${['3', '4', '5']}
        ${'ubuntu'}  | ${'20.04'}   | ${'22.04'} | ${['20.04', '22.04']}
      `(
        'keeps the replaced $newVersion for $versioningId $currentValue',
        async ({ versioningId, currentValue, newVersion, versions }) => {
          const res = await generateFix(
            allVersioning.get(versioningId),
            currentValue,
            currentValue,
            newVersion,
            new Set(versions),
          );

          expect(res.newValue).toBe(newVersion);
          expect(res.isLockfileUpdate).toBeUndefined();
        },
      );

      it('keeps the current value for a versioning without major versions', async () => {
        const res = await generateFix(
          allVersioning.get('exact'),
          'foo',
          'foo',
          'bar',
          new Set(['foo', 'bar']),
        );

        expect(res.newValue).toBe('foo');
        expect(res.isLockfileUpdate).toBeTrue();
      });

      it.each`
        looserRange
        ${'^4.0.0'}
        ${'^3.2.4'}
      `(
        'uses the bump that allows fewer older versions when bumping $looserRange gives ^4.1.0',
        async ({ looserRange }) => {
          const npmVersioning = allVersioning.get('npm');
          const looserBumpVersioning = {
            ...npmVersioning,
            getNewValue: (newValueConfig: NewValueConfig): string | null =>
              newValueConfig.rangeStrategy === 'bump' &&
              newValueConfig.currentValue === looserRange
                ? '^4.1.0'
                : npmVersioning.getNewValue(newValueConfig),
          };

          const res = await generateFix(
            looserBumpVersioning,
            '^3.2.4',
            '3.2.4',
            '4.1.11',
          );

          expect(res.newValue).toBe('^4.1.11');
        },
      );

      it('uses the bump of the replaced value when both bumps allow the same older versions', async () => {
        const res = await generateFix(
          twoBumpsVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.1.11');
      });

      it.each`
        throwingRange | candidate     | newValue
        ${'^4.0.0'}   | ${'replaced'} | ${'>=4.1.11 <5'}
        ${'^3.2.4'}   | ${'current'}  | ${'^4.1.11'}
      `(
        'uses the other bump when bumping $throwingRange throws',
        async ({ throwingRange, candidate, newValue }) => {
          const throwingBumpVersioning = {
            ...twoBumpsVersioning,
            getNewValue: (newValueConfig: NewValueConfig): string | null => {
              if (
                newValueConfig.rangeStrategy === 'bump' &&
                newValueConfig.currentValue === throwingRange
              ) {
                throw new Error('getNewValue error');
              }
              return twoBumpsVersioning.getNewValue(newValueConfig);
            },
          };

          const res = await generateFix(
            throwingBumpVersioning,
            '^3.2.4',
            '3.2.4',
            '4.1.11',
          );

          expect(res.newValue).toBe(newValue);
          expect(logger.logger.debug).toHaveBeenCalledWith(
            expect.objectContaining({ candidate, rangeToBump: throwingRange }),
            'Could not bump the range for a vulnerability fix',
          );
        },
      );

      it('uses the other bump when matches throws while checking one', async () => {
        const throwingMatchesVersioning = {
          ...twoBumpsVersioning,
          matches: (version: string, range: string): boolean => {
            if (range === '^4.1.11') {
              throw new Error('matches error');
            }
            return twoBumpsVersioning.matches(version, range);
          },
        };

        const res = await generateFix(
          throwingMatchesVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('>=4.1.11 <5');
        expect(logger.logger.debug).toHaveBeenCalledWith(
          expect.objectContaining({
            candidate: 'replaced',
            rangeToBump: '^4.0.0',
          }),
          'Could not bump the range for a vulnerability fix',
        );
      });

      it('uses the other bump when isSingleVersion throws while checking one', async () => {
        const throwingSingleVersioning = {
          ...twoBumpsVersioning,
          isSingleVersion: (input: string): boolean => {
            if (input === '^4.1.11') {
              throw new Error('isSingleVersion error');
            }
            return twoBumpsVersioning.isSingleVersion(input);
          },
        };

        const res = await generateFix(
          throwingSingleVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('>=4.1.11 <5');
        expect(logger.logger.debug).toHaveBeenCalledWith(
          expect.objectContaining({
            candidate: 'replaced',
            rangeToBump: '^4.0.0',
          }),
          'Could not bump the range for a vulnerability fix',
        );
      });

      it('keeps the replaced value when checking the current range throws', async () => {
        const npmVersioning = allVersioning.get('npm');
        const throwingMatchesVersioning = {
          ...npmVersioning,
          matches: (version: string, range: string): boolean => {
            if (range === '^3.2.4') {
              throw new Error('matches error');
            }
            return npmVersioning.matches(version, range);
          },
        };

        const res = await generateFix(
          throwingMatchesVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.0.0');
        expect(logger.logger.debug).toHaveBeenCalledWith(
          expect.objectContaining({
            currentValue: '^3.2.4',
            replacedValue: '^4.0.0',
          }),
          'Could not bump the range for a vulnerability fix',
        );
      });

      it('keeps the range when the bump allows only the fix and no later release exists', async () => {
        const res = await generateFix(
          allVersioning.get('npm'),
          '1.x || 2.x',
          '2.5.0',
          '4.1.11',
          new Set(['2.5.0', '3.2.4', '4.0.0', '4.1.0', '4.1.11']),
        );

        expect(res.newValue).toBe('4.x');
      });

      it.each`
        versioningId | currentValue          | newValue
        ${'npm'}     | ${'^2.0.0 || ^3.0.0'} | ${'^4.1.11'}
        ${'poetry'}  | ${'^2.0 || ^3.0'}     | ${'^4.1.11'}
        ${'cargo'}   | ${'^2.0, ^3.0'}       | ${'^4.1.11'}
      `(
        'removes the repeated clause from the bump of $versioningId $currentValue',
        async ({ versioningId, currentValue, newValue }) => {
          const versioningApi = allVersioning.get(versioningId);
          const currentBumpVersioning = {
            ...versioningApi,
            getNewValue: (newValueConfig: NewValueConfig): string | null =>
              newValueConfig.rangeStrategy === 'bump' &&
              newValueConfig.currentValue !== currentValue
                ? null
                : versioningApi.getNewValue(newValueConfig),
          };

          const res = await generateFix(
            currentBumpVersioning,
            currentValue,
            '3.2.4',
            '4.1.11',
          );

          expect(res.newValue).toBe(newValue);
        },
      );

      it('keeps the replaced value when the bump without repeats allows a newer major', async () => {
        const npmVersioning = allVersioning.get('npm');
        const repeatingBumpVersioning = {
          ...npmVersioning,
          getNewValue: (newValueConfig: NewValueConfig): string | null =>
            newValueConfig.rangeStrategy === 'bump'
              ? '>=4.1.11 >=4.1.11'
              : npmVersioning.getNewValue(newValueConfig),
        };

        const res = await generateFix(
          repeatingBumpVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.0.0');
      });

      it('keeps the replaced value when the bump is invalid with and without the repeat', async () => {
        const npmVersioning = allVersioning.get('npm');
        const repeatingBumpVersioning = {
          ...npmVersioning,
          getNewValue: (newValueConfig: NewValueConfig): string | null =>
            newValueConfig.rangeStrategy === 'bump'
              ? '^4.1.11 ^4.1.11'
              : npmVersioning.getNewValue(newValueConfig),
          isValid: (input: string): boolean =>
            !input.startsWith('^4.1.11') && npmVersioning.isValid(input),
        };

        const res = await generateFix(
          repeatingBumpVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.0.0');
      });

      it('keeps the replaced value when removing the repeat changes the allowed versions', async () => {
        const npmVersioning = allVersioning.get('npm');
        const repeatingBumpVersioning = {
          ...npmVersioning,
          getNewValue: (newValueConfig: NewValueConfig): string | null =>
            newValueConfig.rangeStrategy === 'bump'
              ? '^4.1.11 ^4.1.11'
              : npmVersioning.getNewValue(newValueConfig),
          matches: (version: string, range: string): boolean =>
            range !== '^4.1.11 ^4.1.11' &&
            npmVersioning.matches(version, range),
        };

        const res = await generateFix(
          repeatingBumpVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.0.0');
      });

      it('removes the repeated clause when the replace has no value', async () => {
        const npmVersioning = allVersioning.get('npm');
        const noReplaceVersioning = {
          ...npmVersioning,
          getNewValue: (newValueConfig: NewValueConfig): string | null =>
            newValueConfig.rangeStrategy === 'update-lockfile'
              ? null
              : npmVersioning.getNewValue(newValueConfig),
        };

        const res = await generateFix(
          noReplaceVersioning,
          '^2.0.0 || ^3.0.0',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.1.11');
      });

      it('bumps the range when comparing the ranges throws', async () => {
        const throwingSubsetVersioning = {
          ...allVersioning.get('npm'),
          subset: (): boolean => {
            throw new Error('subset error');
          },
        };

        const res = await generateFix(
          throwingSubsetVersioning,
          '^3.2.4',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBe('^4.1.11');
        expect(logger.logger.debug).toHaveBeenCalledWith(
          expect.objectContaining({
            subRange: '^4.1.11',
            superRange: '^4.0.0',
          }),
          'Could not compare ranges for a vulnerability fix',
        );
      });

      it('keeps no value when the replace has none and the bump is an exact pin', async () => {
        const npmVersioning = allVersioning.get('npm');
        const noReplaceVersioning = {
          ...npmVersioning,
          getNewValue: (newValueConfig: NewValueConfig): string | null =>
            newValueConfig.rangeStrategy === 'update-lockfile'
              ? null
              : npmVersioning.getNewValue(newValueConfig),
        };

        const res = await generateFix(
          noReplaceVersioning,
          '3.x',
          '3.2.4',
          '4.1.11',
        );

        expect(res.newValue).toBeNull();
      });

      it('keeps the current value for a lockfile-only update', async () => {
        const res = await generateUpdate(
          { ...config, isLockfileOnly: true, isVulnerabilityAlert: true },
          '^3.2.4',
          allVersioning.get('npm'),
          'update-lockfile',
          '3.2.4',
          'major',
          release({ version: '4.1.11' }),
          vulnerableVersions,
        );

        expect(res.newValue).toBe('^3.2.4');
        expect(res.isLockfileUpdate).toBeTrue();
      });
    });

    it('returns early when there is no current version', async () => {
      const res = await generateUpdate(
        config,
        undefined,
        versioning,
        'replace',
        '',
        'non-major',
        release(),
        allVersions,
      );

      expect(res).toMatchObject({
        bucket: 'non-major',
        newVersion: '1.1.0',
      });
      expect(res.updateType).toBeUndefined();
    });
  });

  describe('removeRepeatedClauses()', () => {
    it.each`
      value                             | expected
      ${'^4.1.11 ^4.1.11'}              | ${'^4.1.11'}
      ${'>=4.1.11 >=4.1.11'}            | ${'>=4.1.11'}
      ${'>= 4.1.11 >= 4.1.11'}          | ${'>= 4.1.11'}
      ${'>= 4.1.11 4.1.11'}             | ${'>= 4.1.11 4.1.11'}
      ${'<= 4.1.11 4.1.11'}             | ${'<= 4.1.11 4.1.11'}
      ${'^4.1.11 || ^4.1.11'}           | ${'^4.1.11'}
      ${'^4.1.11 || ^5.0.0 || ^4.1.11'} | ${'^4.1.11 || ^5.0.0'}
      ${'^4.1.11, ^4.1.11'}             | ${'^4.1.11'}
      ${'~> 4.1, >= 4.1.11, >= 4.1.11'} | ${'~> 4.1, >= 4.1.11'}
      ${'>= 4.1.11 , < 5 , >= 4.1.11'}  | ${'>= 4.1.11 , < 5'}
    `('turns $value into $expected', ({ value, expected }) => {
      expect(removeRepeatedClauses(value)).toBe(expected);
    });
  });
});
