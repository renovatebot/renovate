import { partial } from '~test/util.ts';
import { getConfig } from '../../../../config/defaults.ts';
import type { Release } from '../../../../modules/datasource/types.ts';
import * as allVersioning from '../../../../modules/versioning/index.ts';
import type { Timestamp } from '../../../../util/timestamp.ts';
import { filterVersions } from './filter.ts';
import type { FilterConfig } from './types.ts';

const versioning = allVersioning.get('semver');

describe('workers/repository/process/lookup/filter', () => {
  describe('.filterVersions()', () => {
    it('should filter versions allowed by semver syntax when allowedVersions is not valid version, range or pypi syntax', () => {
      const releases = [
        {
          version: '1.0.1',
          releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
        },
        {
          version: '1.2.0',
          releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
        },
        {
          version: '2.0.0',
          releaseTimestamp: '2021-01-05T00:00:00.000Z' as Timestamp,
        },
        {
          version: '2.1.0',
          releaseTimestamp: '2021-01-07T00:00:00.000Z' as Timestamp,
        },
        // for coverage
        {
          version: 'invalid.version',
          releaseTimestamp: '2021-01-07T00:00:00.000Z' as Timestamp,
        },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        ignoreUnstable: false,
        ignoreDeprecated: false,
        respectLatest: false,
        allowedVersions: '>1',
      });
      const currentVersion = '1.0.0';
      const latestVersion = '2.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '2.0.0', releaseTimestamp: '2021-01-05T00:00:00.000Z' },
        { version: '2.1.0', releaseTimestamp: '2021-01-07T00:00:00.000Z' },
      ]);
    });

    it('should filter versions when allowedVersions templating is used', () => {
      const releases = [
        {
          version: '1.1.0',
          releaseTimestamp: '2021-01-01T00:00:01.000Z' as Timestamp,
        },
        {
          version: '1.2.0',
          releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
        },
        {
          version: '1.3.0',
          releaseTimestamp: '2021-01-03T00:00:00.000Z' as Timestamp,
        },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        ignoreUnstable: false,
        ignoreDeprecated: false,
        respectLatest: false,
        allowedVersions: '<={{major}}.{{add minor 1}}.{{patch}}',
      });
      const currentVersion = '1.0.0';
      const latestVersion = '2.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '1.1.0', releaseTimestamp: '2021-01-01T00:00:01.000Z' },
      ]);
    });

    it('allows unstable major upgrades', () => {
      const nodeVersioning = allVersioning.get('node');

      const releases = [
        { version: '1.0.0-alpha' },
        { version: '1.2.3-beta' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        ignoreUnstable: true,
        ignoreDeprecated: true,
      });
      const currentVersion = '1.0.0-alpha';
      const latestVersion = '1.2.3-beta';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        nodeVersioning,
      );

      expect(filteredVersions).toEqual([{ version: '1.2.3-beta' }]);
    });

    it('ignores version insufficient prefixes', () => {
      const releases = [
        { version: '1.0.1' },
        { version: '1.2.0' },
        { version: '2.0.0', isDeprecated: true },
        { version: '2.1.0' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        ignoreUnstable: true,
        ignoreDeprecated: true,
      });
      const currentVersion = 'v1.0.1';
      const latestVersion = 'v2.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '1.2.0' },
        { version: '2.1.0' },
      ]);
    });

    it('single version range, but invalid current version (for coverage)', () => {
      const mavenVersioning = allVersioning.get('maven');

      const releases = [
        { version: '1.0.1' },
        { version: '1.2.0' },
        { version: '2.0.0' },
        { version: '2.2.0' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        ignoreUnstable: false,
        ignoreDeprecated: false,
        respectLatest: true,
      });
      // valid version range, but invalid version
      const currentVersion = '[1.0.1]';
      const latestVersion = '2.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        mavenVersioning,
      );

      expect(filteredVersions).toEqual([
        { version: '1.0.1' },
        { version: '1.2.0' },
        { version: '2.0.0' },
      ]);
    });

    it('filters versions with major increment greater than maxMajorIncrement', () => {
      const releases = [
        { version: '19.2.0' },
        { version: '20.0.0' },
        { version: '21.0.0' },
        { version: '2023.3.3' },
        { version: '2024.1.1' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        maxMajorIncrement: 50,
      });
      const currentVersion = '19.2.0';
      const latestVersion = '2024.1.1';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '20.0.0' },
        { version: '21.0.0' },
      ]);
    });

    it.each([
      {
        scheme: 'azure-rest-api',
        current: '2024-11-01',
        releases: ['2025-05-01', '2026-03-01-preview'],
        expected: ['2025-05-01', '2026-03-01-preview'],
      },
      {
        scheme: 'maven',
        current: '20241101',
        releases: ['20250501', '20250230', '99999999'],
        expected: ['20250501'],
      },
      {
        scheme: 'maven',
        current: '20240229-SNAPSHOT',
        releases: [
          '20250301-RC1',
          '20250301rc1',
          '20250301.Final',
          '20250301-rc.1',
          '20250301.1.2',
        ],
        expected: [
          '20250301-RC1',
          '20250301rc1',
          '20250301.Final',
          '20250301-rc.1',
        ],
      },
      {
        scheme: 'maven',
        current: '20240230',
        releases: ['20250501'],
        expected: [],
      },
      {
        scheme: 'maven',
        current: '1500-01-01',
        releases: ['2500-01-01'],
        expected: [],
      },
      {
        scheme: 'maven',
        current: '5.0.0',
        releases: ['6.0.0', '20250501'],
        expected: ['6.0.0'],
      },
      {
        scheme: 'semver',
        current: '19.0.0',
        releases: ['22.0.0', '999.0.0', '2025.0.0'],
        expected: ['22.0.0'],
      },
    ])(
      'applies the default major increment limit to $scheme from $current',
      ({ scheme, current, releases, expected }) => {
        const config = partial<FilterConfig>({
          maxMajorIncrement: getConfig().maxMajorIncrement,
          ignoreUnstable: false,
        });
        expect(
          filterVersions(
            config,
            current,
            releases[0],
            releases.map((version) => ({ version })),
            allVersioning.get(scheme),
          ).map((r) => r.version),
        ).toEqual(expected);
      },
    );

    it('honors an explicit major increment limit for calendar versions', () => {
      const releases = ['2024-12-01', '2025-05-01'].map((version) => ({
        version,
      }));
      expect(
        filterVersions(
          partial<FilterConfig>({ maxMajorIncrement: 500 }),
          '2024-11-01',
          '2025-05-01',
          releases,
          allVersioning.get('azure-rest-api'),
        ),
      ).toEqual([{ version: '2024-12-01' }]);
    });

    it('allows all versions when maxMajorIncrement is 0', () => {
      const releases = [
        { version: '19.2.0' },
        { version: '20.0.0' },
        { version: '2023.3.3' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        maxMajorIncrement: 0,
      });
      const currentVersion = '19.2.0';
      const latestVersion = '2023.3.3';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '20.0.0' },
        { version: '2023.3.3' },
      ]);
    });

    it('coerces release versions that semver cannot parse when falling back to semver ranges', () => {
      const dockerVersioning = allVersioning.get('docker');

      const releases = [
        { version: '1.2.3.4' },
        { version: '2.0.0' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        // `>=1.0.0` is not valid docker versioning but is a valid semver range,
        // so allowedVersions falls back to semver - and `1.2.3.4` is a valid
        // docker version that semver has to coerce before it can match
        versioning: 'docker',
        allowedVersions: '>=1.0.0',
        ignoreUnstable: false,
        ignoreDeprecated: false,
        respectLatest: false,
      });

      const filteredVersions = filterVersions(
        config,
        '1.0.0',
        '2.0.0',
        releases,
        dockerVersioning,
      );

      expect(filteredVersions).toEqual([
        { version: '1.2.3.4' },
        { version: '2.0.0' },
      ]);
    });

    it('returns no versions if there is no current version', () => {
      const releases = [{ version: '1.0.1' }, { version: '1.2.0' }];

      expect(
        filterVersions(
          partial<FilterConfig>({}),
          '',
          '1.2.0',
          releases,
          versioning,
        ),
      ).toBeEmpty();
    });

    it('keeps every release if the current major cannot be determined', () => {
      const releases = [
        { version: '20.0.0' },
        { version: '2023.3.3' },
      ] satisfies Release[];

      // without a current major there is nothing to measure the increment against
      const versioningWithoutMajor = {
        ...versioning,
        getMajor: () => null,
      };

      const filteredVersions = filterVersions(
        partial<FilterConfig>({ maxMajorIncrement: 1 }),
        '19.2.0',
        '2023.3.3',
        releases,
        versioningWithoutMajor,
      );

      expect(filteredVersions).toEqual([
        { version: '20.0.0' },
        { version: '2023.3.3' },
      ]);
    });

    it('keeps a release whose major cannot be determined', () => {
      const releases = [
        { version: '20.0.0' },
        { version: '25.0.0' },
        { version: '2023.3.3' },
      ] satisfies Release[];

      const versioningWithoutReleaseMajor = {
        ...versioning,
        getMajor: (version: string) =>
          version === '2023.3.3' ? null : versioning.getMajor(version),
      };

      const filteredVersions = filterVersions(
        partial<FilterConfig>({ maxMajorIncrement: 1 }),
        '19.2.0',
        '2023.3.3',
        releases,
        versioningWithoutReleaseMajor,
      );

      // 25.0.0 exceeds the increment and is dropped, proving the filter ran,
      // while the release without a major is kept rather than discarded
      expect(filteredVersions).toEqual([
        { version: '20.0.0' },
        { version: '2023.3.3' },
      ]);
    });

    it('filters with maxMajorIncrement set to 1', () => {
      const releases = [
        { version: '1.0.1' },
        { version: '1.2.0' },
        { version: '2.0.0' },
        { version: '3.0.0' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        maxMajorIncrement: 1,
      });
      const currentVersion = '1.0.0';
      const latestVersion = '3.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '1.0.1' },
        { version: '1.2.0' },
        { version: '2.0.0' },
      ]);
    });

    it('handles maxMajorIncrement with 0.x versions', () => {
      const releases = [
        { version: '0.1.0' },
        { version: '0.2.0' },
        { version: '1.0.0' },
        { version: '2.0.0' },
      ] satisfies Release[];

      const config = partial<FilterConfig>({
        maxMajorIncrement: 1,
      });
      const currentVersion = '0.0.1';
      const latestVersion = '2.0.0';

      const filteredVersions = filterVersions(
        config,
        currentVersion,
        latestVersion,
        releases,
        versioning,
      );

      expect(filteredVersions).toEqual([
        { version: '0.1.0' },
        { version: '0.2.0' },
        { version: '1.0.0' },
      ]);
    });
  });
});
