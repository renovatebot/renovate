import pep440 from '../../modules/versioning/pep440/index.ts';
import { CurrentVersionMatcher } from './current-version.ts';

describe('util/package-rules/current-version', () => {
  const matcher = new CurrentVersionMatcher();

  describe('match', () => {
    it.each`
      versioning          | currentVersion   | matchCurrentVersion | expected
      ${'semver-coerced'} | ${'v2026.10.16'} | ${'<2026.10.17'}    | ${true}
      ${'semver-coerced'} | ${'v2026.10.17'} | ${'<2026.10.17'}    | ${false}
      ${'semver-coerced'} | ${'2026.10.18'}  | ${'<2026.10.17'}    | ${false}
      ${'semver-coerced'} | ${'1.29.2'}      | ${'>=1.29.2'}       | ${true}
      ${'semver-coerced'} | ${'v1.29.1'}     | ${'>=1.29.2'}       | ${false}
      ${'semver-coerced'} | ${'v1.2.3'}      | ${'v1.2.3'}         | ${true}
      ${'semver-coerced'} | ${'1.2.4'}       | ${'1.2.3'}          | ${false}
      ${'semver-coerced'} | ${'1.5.0'}       | ${'1.x'}            | ${true}
      ${'semver-coerced'} | ${'3.0.0'}       | ${'1.x'}            | ${false}
      ${'semver-coerced'} | ${'1.5.0'}       | ${'1 || 2'}         | ${true}
      ${'semver-coerced'} | ${'3.0.0'}       | ${'1 || 2'}         | ${false}
      ${undefined}        | ${'1.29.1'}      | ${'<1.29.2'}        | ${true}
      ${undefined}        | ${'1.29.2'}      | ${'<1.29.2'}        | ${false}
      ${undefined}        | ${'1.2.3'}       | ${'1.2.3'}          | ${true}
    `(
      'matches range $matchCurrentVersion against $currentVersion with $versioning versioning',
      ({ versioning, currentVersion, matchCurrentVersion, expected }) => {
        expect(
          matcher.matches(
            { versioning, currentValue: currentVersion, currentVersion },
            { matchCurrentVersion },
          ),
        ).toBe(expected);
      },
    );

    it('returns true for null versioning', () => {
      const result = matcher.matches(
        {
          // @ts-expect-error: for testing
          versioning: null,
          currentValue: '1.2.3',
        },
        {
          matchCurrentVersion: '1.2.3',
        },
      );
      expect(result).toBeTrue();
    });

    it('return false on version exception', () => {
      const spy = vi.spyOn(pep440, 'isValid').mockImplementationOnce(() => {
        throw new Error();
      });
      const result = matcher.matches(
        {
          versioning: 'pep440',
          currentValue: '===>1.2.3',
        },
        {
          matchCurrentVersion: '1.2.3',
        },
      );
      expect(result).toBeFalse();
      expect(spy.mock.calls).toHaveLength(1);
    });

    it('return true for a valid match', () => {
      const result = matcher.matches(
        {
          versioning: 'pep440',
          currentValue: '1.2.3',
        },
        {
          matchCurrentVersion: '<1.2.3.5',
        },
      );
      expect(result).toBeTrue();
    });

    it('return false if no version could be found', () => {
      const result = matcher.matches(
        {
          versioning: 'pep440',
          currentValue: 'aaaaaa',
          lockedVersion: 'bbbbbb',
        },
        {
          matchCurrentVersion: 'bbbbbb',
        },
      );
      expect(result).toBeFalse();
    });

    it('case insensitive match', () => {
      const result = matcher.matches(
        {
          versioning: 'pep440',
          currentValue: 'bbbbbb',
        },
        {
          matchCurrentVersion: '/BBB.*/i',
        },
      );
      expect(result).toBeTrue();
    });

    it('return false for regex version non match', () => {
      const result = matcher.matches(
        {
          versioning: 'ruby',
          currentValue: '"~> 1.1.0"',
          lockedVersion: '1.1.4',
        },
        {
          matchCurrentVersion: '/^v?[~ -]?0/',
        },
      );
      expect(result).toBeFalse();
    });

    it('return true for regex version match', () => {
      const result = matcher.matches(
        {
          versioning: 'ruby',
          currentValue: '"~> 0.1.0"',
          lockedVersion: '0.1.0',
        },
        {
          matchCurrentVersion: '/^v?[~ -]?0/',
        },
      );
      expect(result).toBeTrue();
    });

    it('return false for regex value match', () => {
      const result = matcher.matches(
        {
          versioning: 'ruby',
          currentValue: '"~> 0.1.0"',
        },
        {
          matchCurrentVersion: '/^v?[~ -]?0/',
        },
      );
      expect(result).toBeFalse();
    });

    it('return true for same-major verisioning if version lies in expected range', () => {
      const result = matcher.matches(
        {
          versioning: 'same-major',
          currentValue: '6.0.300',
        },
        {
          matchCurrentVersion: '6.0.400',
        },
      );
      expect(result).toBeTrue();
    });

    it('return false for same-major verisioning if version lies outside of expected range', () => {
      const result = matcher.matches(
        {
          versioning: 'same-major',
          currentValue: '6.0.300',
        },
        {
          matchCurrentVersion: '6.0.100',
        },
      );
      expect(result).toBeFalse();
    });
  });
});
