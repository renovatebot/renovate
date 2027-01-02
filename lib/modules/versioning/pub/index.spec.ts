import { api as pub } from './index.ts';

describe('modules/versioning/pub/index', () => {
  it.each`
    version                   | expected
    ${'1.2.3'}                | ${true}
    ${'01.2.3'}               | ${true}
    ${'0.0.1-dev.1'}          | ${true}
    ${'1.2.3+build.1'}        | ${true}
    ${'2.4.5+1'}              | ${true}
    ${'1.2.3-rc.1+build.01'}  | ${true}
    ${'9007199254740992.0.0'} | ${false}
    ${'0.9007199254740992.0'} | ${false}
    ${'0.0.9007199254740992'} | ${false}
    ${'v1.2.3'}               | ${false}
    ${'1.2'}                  | ${false}
    ${'=1.2.3'}               | ${false}
    ${'^1.2.3'}               | ${false}
    ${'any'}                  | ${false}
    ${''}                     | ${false}
    ${null}                   | ${false}
    ${undefined}              | ${false}
  `('isVersion($version) === $expected', ({ version, expected }) => {
    expect(pub.isVersion(version)).toBe(expected);
  });

  it.each`
    constraint         | expected
    ${'1.2.3'}         | ${true}
    ${'  1.2.3  '}     | ${true}
    ${'0.0.1-dev.1+1'} | ${true}
    ${'=1.2.3'}        | ${false}
    ${'^1.2.3'}        | ${false}
    ${'any'}           | ${false}
    ${null}            | ${false}
  `(
    'isSingleVersion("$constraint") === $expected',
    ({ constraint, expected }) => {
      expect(pub.isSingleVersion(constraint)).toBe(expected);
    },
  );

  it.each`
    version            | expected
    ${'1.2.3'}         | ${true}
    ${'2.4.5+1'}       | ${true}
    ${'0.0.1-dev.1'}   | ${false}
    ${'2.4.5-dev.1+1'} | ${false}
    ${'invalid'}       | ${false}
  `('isStable("$version") === $expected', ({ version, expected }) => {
    expect(pub.isStable(version)).toBe(expected);
  });

  it('extracts major, minor, and patch components', () => {
    expect(pub.getMajor('2.4.5+1')).toBe(2);
    expect(pub.getMinor('2.4.5+1')).toBe(4);
    expect(pub.getPatch('2.4.5+1')).toBe(5);
    expect(pub.getMajor('invalid')).toBeNull();
    expect(pub.getMinor('invalid')).toBeNull();
    expect(pub.getPatch('invalid')).toBeNull();
  });

  describe('ordering, equality, and build metadata (pub_semver)', () => {
    // Ordered list from dart-lang/tools pub_semver test/version_test.dart plus sqflite build releases.
    const orderedVersions = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0-rc.1+build.1',
      '1.0.0',
      '1.0.0+0.3.7',
      '1.3.7+build',
      '1.3.7+build.2.b8f12d7',
      '1.3.7+build.11.e0f985a',
      '2.0.0-0',
      '2.0.0--1',
      '2.0.0',
      '2.1.0',
      '2.4.4',
      '2.4.4+1',
      '2.4.4+2',
      '2.4.5',
      '2.4.5+1',
      '2.4.5+2',
      '2.4.5+10',
      '2.4.5+a',
      '2.4.5+b',
      '2.4.6',
      '2.11.0',
      '2.11.1',
    ];

    it('orders every pair consistently across sortVersions, equals, and isGreaterThan', () => {
      for (let i = 0; i < orderedVersions.length; i += 1) {
        for (let j = 0; j < orderedVersions.length; j += 1) {
          const a = orderedVersions[i];
          const b = orderedVersions[j];
          const expectedCmp = Math.sign(i - j);
          expect(pub.sortVersions(a, b)).toBe(expectedCmp);
          expect(pub.equals(a, b)).toBe(i === j);
          expect(pub.isGreaterThan(a, b)).toBe(i > j);
        }
      }
    });

    it('canonicalizes numeric leading zeros while keeping hex alphanumeric parts distinct', () => {
      expect(pub.equals('01.2.3', '1.2.3')).toBe(true);
      expect(pub.equals('1.2.3-01', '1.2.3-1')).toBe(true);
      expect(pub.equals('1.2.3+01', '1.2.3+1')).toBe(true);
      expect(pub.equals('1.0.0-0xA', '1.0.0-10')).toBe(false);
      expect(pub.equals('1.0.0+0xFF', '1.0.0+255')).toBe(false);
      expect(pub.isGreaterThan('1.0.0-0xA', '1.0.0-10')).toBe(true);
      expect(pub.isGreaterThan('1.0.0+0xFF', '1.0.0+255')).toBe(true);
      expect(pub.isGreaterThan('1.0.0-alpha.1', '1.0.0-alpha')).toBe(true);
      expect(pub.sortVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
      expect(pub.sortVersions('1.0.0-alpha.1', '1.0.0-alpha')).toBe(1);
    });

    it('handles invalid inputs in sortVersions, equals, and isGreaterThan', () => {
      expect(pub.sortVersions('invalid', '1.0.0')).toBe(0);
      expect(pub.sortVersions('1.0.0', 'invalid')).toBe(0);
      expect(pub.equals('invalid', '1.0.0')).toBe(false);
      expect(pub.isGreaterThan('invalid', '1.0.0')).toBe(false);
    });
  });

  it.each`
    version          | range                      | expected
    ${'0.0.1'}       | ${'^0.0.0'}                | ${true}
    ${'0.0.2'}       | ${'^0.0.1'}                | ${true}
    ${'0.0.9'}       | ${'^0.0.1'}                | ${true}
    ${'0.1.0'}       | ${'^0.0.1'}                | ${false}
    ${'0.0.1'}       | ${'^0.0.1-dev.1'}          | ${true}
    ${'0.0.2'}       | ${'^0.0.1-dev.1'}          | ${true}
    ${'0.1.0-dev.1'} | ${'^0.0.1-dev.1'}          | ${false}
    ${'0.1.2'}       | ${'^0.1.0'}                | ${true}
    ${'0.2.0'}       | ${'^0.1.0'}                | ${false}
    ${'1.5.0'}       | ${'^1.2.3'}                | ${true}
    ${'2.0.0'}       | ${'^1.2.3'}                | ${false}
    ${'2.0.0-dev.1'} | ${'^1.2.3'}                | ${false}
    ${'1.2.3'}       | ${'any'}                   | ${true}
    ${'1.2.3'}       | ${'>=1.0.0 <2.0.0'}        | ${true}
    ${'1.2.3'}       | ${'> 1.0.0 <= 2.0.0'}      | ${true}
    ${'1.2.3'}       | ${'>=1.0.0<2.0.0'}         | ${true}
    ${'2.0.0'}       | ${'>=1.0.0 <2.0.0'}        | ${false}
    ${'2.0.0-dev.1'} | ${'>=1.0.0 <2.0.0'}        | ${false}
    ${'1.0.0-dev.3'} | ${'>=1.0.0-dev.2 <1.0.0'}  | ${true}
    ${'1.0.0'}       | ${'>=1.0.0-dev.2 <1.0.0'}  | ${false}
    ${'2.4.5+1'}     | ${'^2.4.5'}                | ${true}
    ${'2.4.5'}       | ${'^2.4.5+1'}              | ${false}
    ${'2.4.5+1'}     | ${'^2.4.5+1'}              | ${true}
    ${'2.4.5+2'}     | ${'^2.4.5+1'}              | ${true}
    ${'2.4.5+1'}     | ${'2.4.5'}                 | ${false}
    ${'2.4.5+1'}     | ${'2.4.5+1'}               | ${true}
    ${'2.4.5+1'}     | ${'>2.4.5'}                | ${true}
    ${'2.4.5'}       | ${'>2.4.5'}                | ${false}
    ${'2.4.5+1'}     | ${'<=2.4.5'}               | ${false}
    ${'2.4.5'}       | ${'<=2.4.5'}               | ${true}
    ${'2.4.5'}       | ${'<2.4.5+1'}              | ${true}
    ${'2.4.5-dev.1'} | ${'<2.4.5+1'}              | ${true}
    ${'2.4.5+1'}     | ${'<2.4.5+1'}              | ${false}
    ${'1.2.3'}       | ${'>=2.0.0 <1.0.0'}        | ${false}
    ${'1.2.3'}       | ${'>1.2.3 <1.2.3'}         | ${false}
    ${'1.2.3'}       | ${'>1.0.0 >=1.2.3 <1.3.0'} | ${true}
    ${'1.2.3'}       | ${'>=1.2.3 >1.2.3 <1.3.0'} | ${false}
    ${'1.2.3'}       | ${'<=1.2.3 <1.2.3'}        | ${false}
    ${'1.2.3'}       | ${'<=1.3.0 <1.2.3'}        | ${false}
    ${'v1.2.3'}      | ${'^1.0.0'}                | ${false}
    ${'1.2.3'}       | ${'~1.2.0'}                | ${false}
  `(
    'matches("$version", "$range") === $expected',
    ({ version, range, expected }) => {
      expect(pub.matches(version, range)).toBe(expected);
    },
  );

  it.each`
    versions                             | range               | expected
    ${['0.0.1', '0.0.2', '0.1.0']}       | ${'^0.0.1'}         | ${'0.0.2'}
    ${['0.1.0', '0.1.5', '0.2.0']}       | ${'^0.1.0'}         | ${'0.1.5'}
    ${['1.0.0', '1.4.2', '2.0.0']}       | ${'^1.0.0'}         | ${'1.4.2'}
    ${['0.1.0', '1.0.0', '2.3.4']}       | ${'any'}            | ${'2.3.4'}
    ${['0.0.1', '0.0.2-dev.1', '0.0.2']} | ${'^0.0.1'}         | ${'0.0.2'}
    ${['1.0.0', '1.1.0-dev.1']}          | ${'^1.0.0'}         | ${'1.0.0'}
    ${['1.1.0-dev.1', '1.0.0']}          | ${'^1.0.0'}         | ${'1.0.0'}
    ${['1.0.0-dev.1', '1.0.0-dev.2']}    | ${'^1.0.0-dev.1'}   | ${'1.0.0-dev.2'}
    ${['2.4.5', '2.4.5+1', '2.4.5+2']}   | ${'^2.4.5'}         | ${'2.4.5+2'}
    ${['2.4.5+2', '2.4.5+1', '2.4.5']}   | ${'^2.4.5'}         | ${'2.4.5+2'}
    ${['2.4.5', '2.4.5+1', 'invalid']}   | ${'<=2.4.5'}        | ${'2.4.5'}
    ${['1.0.0', '1.2.0']}                | ${'>=2.0.0 <1.0.0'} | ${null}
    ${['1.0.0', '1.2.0']}                | ${'~1.0.0'}         | ${null}
    ${['2.0.0']}                         | ${'^1.0.0'}         | ${null}
  `(
    'getSatisfyingVersion($versions, "$range") === "$expected"',
    ({ versions, range, expected }) => {
      expect(pub.getSatisfyingVersion(versions, range)).toBe(expected);
    },
  );

  it.each`
    versions                           | range               | expected
    ${['0.0.1', '0.0.2', '0.1.0']}     | ${'^0.0.1'}         | ${'0.0.1'}
    ${['0.0.2', '0.0.3', '0.1.0']}     | ${'^0.0.1'}         | ${'0.0.2'}
    ${['0.1.0', '1.0.0']}              | ${'any'}            | ${'0.1.0'}
    ${['2.4.5+2', '2.4.5+1', '2.4.5']} | ${'^2.4.5'}         | ${'2.4.5'}
    ${['2.4.5+2', '2.4.5+1', '2.4.5']} | ${'^2.4.5+1'}       | ${'2.4.5+1'}
    ${['1.0.1-dev.1', '1.0.1']}        | ${'^1.0.0'}         | ${'1.0.1'}
    ${['1.0.0-dev.1', '1.0.0']}        | ${'^1.0.0-dev.1'}   | ${'1.0.0-dev.1'}
    ${['1.0.1-dev.1', '1.0.1-dev.2']}  | ${'^1.0.0'}         | ${'1.0.1-dev.1'}
    ${['1.0.0', '1.2.0']}              | ${'>=2.0.0 <1.0.0'} | ${null}
    ${['1.0.0', '1.2.0']}              | ${'~1.0.0'}         | ${null}
    ${['2.0.0']}                       | ${'^1.0.0'}         | ${null}
  `(
    'minSatisfyingVersion($versions, "$range") === "$expected"',
    ({ versions, range, expected }) => {
      expect(pub.minSatisfyingVersion(versions, range)).toBe(expected);
    },
  );

  it.each`
    version                     | expected
    ${'any'}                    | ${true}
    ${'  any  '}                | ${true}
    ${'^0.0.1'}                 | ${true}
    ${'^ 0.0.1'}                | ${true}
    ${'^0.1.2'}                 | ${true}
    ${'^1.2.3'}                 | ${true}
    ${'^2.4.5+1'}               | ${true}
    ${'>=1.0.0 <2.0.0'}         | ${true}
    ${'>= 1.0.0 < 2.0.0'}       | ${true}
    ${'>=1.0.0<2.0.0'}          | ${true}
    ${'1.2.3'}                  | ${true}
    ${'1.2.3+1'}                | ${true}
    ${'01.2.3'}                 | ${true}
    ${'>=2.0.0 <1.0.0'}         | ${true}
    ${''}                       | ${false}
    ${'   '}                    | ${false}
    ${null}                     | ${false}
    ${'invalid'}                | ${false}
    ${'>=9007199254740992.0.0'} | ${false}
    ${'>='}                     | ${false}
    ${'^foo'}                   | ${false}
    ${'v1.2.3'}                 | ${false}
    ${'=1.2.3'}                 | ${false}
    ${'~1.2.3'}                 | ${false}
    ${'1.x'}                    | ${false}
    ${'*'}                      | ${false}
    ${'^1.0.0 || ^2.0.0'}       | ${false}
    ${'^1.0.0 <2.0.0'}          | ${false}
    ${'1.0.0 - 2.0.0'}          | ${false}
    ${'1.2.3foo'}               | ${false}
  `('isValid("$version") === $expected', ({ version, expected }) => {
    expect(pub.isValid(version)).toBe(expected);
  });

  it.each`
    version      | range               | expected
    ${'0.0.1'}   | ${'^0.0.2'}         | ${true}
    ${'0.0.2'}   | ${'^0.0.1'}         | ${false}
    ${'0.9.0'}   | ${'^1.0.0'}         | ${true}
    ${'2.4.5'}   | ${'^2.4.5+1'}       | ${true}
    ${'2.4.5+1'} | ${'^2.4.5+1'}       | ${false}
    ${'2.4.5'}   | ${'>2.4.5'}         | ${true}
    ${'2.4.5'}   | ${'>=2.4.5'}        | ${false}
    ${'0.0.1'}   | ${'any'}            | ${false}
    ${'0.0.1'}   | ${'<1.0.0'}         | ${false}
    ${'0.0.1'}   | ${'>=2.0.0 <1.0.0'} | ${false}
    ${'v0.0.1'}  | ${'^0.0.2'}         | ${false}
    ${'0.0.1'}   | ${'~0.0.2'}         | ${false}
  `(
    'isLessThanRange("$version", "$range") === $expected',
    ({ version, range, expected }) => {
      expect(pub.isLessThanRange?.(version, range)).toBe(expected);
    },
  );

  it.each`
    subRange            | superRange          | expected
    ${'^0.0.2'}         | ${'^0.0.1'}         | ${true}
    ${'^0.0.1'}         | ${'^0.0.2'}         | ${false}
    ${'^1.2.0'}         | ${'^1.0.0'}         | ${true}
    ${'^2.4.5+1'}       | ${'^2.4.5'}         | ${true}
    ${'^2.4.5'}         | ${'^2.4.5+1'}       | ${false}
    ${'>2.4.5'}         | ${'>=2.4.5'}        | ${true}
    ${'>=2.4.5'}        | ${'>2.4.5'}         | ${false}
    ${'<2.4.5'}         | ${'<=2.4.5'}        | ${true}
    ${'<=2.4.5'}        | ${'<2.4.5'}         | ${false}
    ${'<=2.4.5+1'}      | ${'<=2.4.5'}        | ${false}
    ${'<=2.4.5'}        | ${'<=2.4.5+1'}      | ${true}
    ${'<2.4.5+1'}       | ${'<=2.4.5+1'}      | ${true}
    ${'<=2.4.5+1'}      | ${'<2.4.5+1'}       | ${false}
    ${'^1.0.0'}         | ${'any'}            | ${true}
    ${'any'}            | ${'^1.0.0'}         | ${false}
    ${'>=1.0.0'}        | ${'<=2.0.0'}        | ${false}
    ${'<=2.0.0'}        | ${'>=1.0.0'}        | ${false}
    ${'>=2.0.0 <1.0.0'} | ${'^1.0.0'}         | ${true}
    ${'^1.0.0'}         | ${'>=2.0.0 <1.0.0'} | ${false}
    ${'~1.0.0'}         | ${'^1.0.0'}         | ${undefined}
    ${'^1.0.0'}         | ${'~1.0.0'}         | ${undefined}
  `(
    'subset("$subRange", "$superRange") === $expected',
    ({ subRange, superRange, expected }) => {
      expect(pub.subset?.(subRange, superRange)).toBe(expected);
    },
  );

  it.each`
    range1              | range2         | expected
    ${'^0.0.1'}         | ${'^0.0.2'}    | ${true}
    ${'^0.0.1'}         | ${'^0.1.0'}    | ${false}
    ${'2.4.5'}          | ${'2.4.5+1'}   | ${false}
    ${'<=2.4.5'}        | ${'>=2.4.5+1'} | ${false}
    ${'<=2.4.5'}        | ${'>=2.4.5'}   | ${true}
    ${'<2.4.5'}         | ${'>=2.4.5'}   | ${false}
    ${'<=2.4.5'}        | ${'>2.4.5'}    | ${false}
    ${'^2.4.5'}         | ${'>=2.4.5+1'} | ${true}
    ${'^1.0.0'}         | ${'any'}       | ${true}
    ${'>=2.0.0 <1.0.0'} | ${'^1.0.0'}    | ${false}
    ${'~1.0.0'}         | ${'^1.0.0'}    | ${false}
    ${'^1.0.0'}         | ${'~1.0.0'}    | ${false}
  `(
    'intersects("$range1", "$range2") === $expected',
    ({ range1, range2, expected }) => {
      expect(pub.intersects?.(range1, range2)).toBe(expected);
    },
  );

  it.each`
    currentValue          | rangeStrategy        | currentVersion | newVersion       | expected
    ${'any'}              | ${'bump'}            | ${'1.0.0'}     | ${'2.0.0'}       | ${'any'}
    ${'any'}              | ${'replace'}         | ${'1.0.0'}     | ${'2.0.0'}       | ${'any'}
    ${'^0.0.1'}           | ${'replace'}         | ${'0.0.1'}     | ${'0.0.2'}       | ${'^0.0.1'}
    ${'^0.0.1'}           | ${'update-lockfile'} | ${'0.0.1'}     | ${'0.0.2'}       | ${'^0.0.1'}
    ${'^0.0.1'}           | ${'bump'}            | ${'0.0.1'}     | ${'0.0.2'}       | ${'^0.0.2'}
    ${'^0.0.1'}           | ${'replace'}         | ${'0.0.1'}     | ${'0.1.0'}       | ${'^0.1.0'}
    ${'^0.0.1'}           | ${'replace'}         | ${'0.0.1'}     | ${'0.1.2'}       | ${'^0.1.0'}
    ${'^0.0.1'}           | ${'widen'}           | ${'0.0.1'}     | ${'0.0.2'}       | ${'^0.0.1'}
    ${'^0.0.1'}           | ${'widen'}           | ${'0.0.1'}     | ${'0.1.0'}       | ${'>=0.0.1 <0.2.0'}
    ${'^0.1.0'}           | ${'replace'}         | ${'0.1.0'}     | ${'0.1.2'}       | ${'^0.1.0'}
    ${'^0.1.0'}           | ${'replace'}         | ${'0.1.0'}     | ${'0.2.0'}       | ${'^0.2.0'}
    ${'^0.1.2'}           | ${'widen'}           | ${'0.1.2'}     | ${'0.2.0'}       | ${'>=0.1.2 <0.3.0'}
    ${'^0.1.2'}           | ${'widen'}           | ${'0.1.2'}     | ${'1.0.0'}       | ${'>=0.1.2 <2.0.0'}
    ${'^1.2.3'}           | ${'widen'}           | ${'1.2.3'}     | ${'1.5.0'}       | ${'^1.2.3'}
    ${'^1.2.3'}           | ${'widen'}           | ${'1.2.3'}     | ${'2.0.0'}       | ${'>=1.2.3 <3.0.0'}
    ${'^1.2.3'}           | ${'widen'}           | ${'1.2.3'}     | ${'2.0.0-dev.1'} | ${'>=1.2.3 <3.0.0'}
    ${'^1.2.3'}           | ${'widen'}           | ${'1.2.3'}     | ${'0.9.0'}       | ${'>=0.9.0 <2.0.0'}
    ${'>=1.8.0 <1.9.0'}   | ${'widen'}           | ${'1.8.0'}     | ${'1.9.0'}       | ${'>=1.8.0 <1.10.0'}
    ${'>=3.4.0 <3.6.0'}   | ${'widen'}           | ${'3.4.0'}     | ${'3.14.4'}      | ${'>=3.4.0 <3.15.0'}
    ${'>=1.0.0 <2.0.0'}   | ${'widen'}           | ${'1.0.0'}     | ${'1.5.0'}       | ${'>=1.0.0 <2.0.0'}
    ${'>=2.0.0 <1.0.0'}   | ${'replace'}         | ${'2.0.0'}     | ${'2.5.0'}       | ${'>=2.0.0 <3.0.0'}
    ${'^ 1.0.0'}          | ${'replace'}         | ${'1.0.0'}     | ${'2.1.0'}       | ${'^ 2.0.0'}
    ${'^1.0.0'}           | ${'replace'}         | ${undefined}   | ${'2.1.0'}       | ${'^2.1.0'}
    ${'^1.0.0'}           | ${'replace'}         | ${'1.0.0'}     | ${'2.0.0-dev.1'} | ${'^2.0.0-dev.1'}
    ${'^1.0.0'}           | ${'bump'}            | ${'1.0.0'}     | ${'1.2.0'}       | ${'^1.2.0'}
    ${'^2.4.5'}           | ${'replace'}         | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'^2.4.5'}
    ${'^2.4.5'}           | ${'update-lockfile'} | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'^2.4.5'}
    ${'^2.4.5'}           | ${'bump'}            | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'^2.4.5+1'}
    ${'^2.4.5+1'}         | ${'replace'}         | ${'2.4.5+1'}   | ${'2.4.5'}       | ${'^2.4.5'}
    ${'1.0.0'}            | ${'replace'}         | ${'1.0.0'}     | ${'1.1.0'}       | ${'1.1.0'}
    ${'2.4.5'}            | ${'replace'}         | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'2.4.5+1'}
    ${'<=2.4.5'}          | ${'replace'}         | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'<=2.4.5+1'}
    ${'>=2.4.5 <=2.4.5'}  | ${'bump'}            | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'>=2.4.5+1 <=2.4.5+1'}
    ${'>=2.4.5 <=3.0.0'}  | ${'bump'}            | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'>=2.4.5+1 <=3.0.0'}
    ${'>=1.0.0 <2.0.0'}   | ${'bump'}            | ${'1.0.0'}     | ${'2.0.0'}       | ${'>=2.0.0 <3.0.0'}
    ${'>=1.0.0 <2.0.0'}   | ${'bump'}            | ${'1.0.0'}     | ${'1.2.0'}       | ${'>=1.2.0 <2.0.0'}
    ${'>= 1.0.0 < 2.0.0'} | ${'replace'}         | ${'1.0.0'}     | ${'2.0.0'}       | ${'>= 1.0.0 < 3.0.0'}
    ${'>=1.0.0 <1.2.0'}   | ${'replace'}         | ${'1.0.0'}     | ${'1.2.0'}       | ${'>=1.0.0 <1.3.0'}
    ${'<2.4.5+1'}         | ${'replace'}         | ${'2.4.5'}     | ${'2.4.5+1'}     | ${'<2.4.6'}
    ${'>1.0.0 <2.0.0'}    | ${'replace'}         | ${'1.0.0'}     | ${'2.0.0'}       | ${'>1.0.0 <3.0.0'}
    ${'>2.0.0'}           | ${'replace'}         | ${'2.1.0'}     | ${'1.9.0'}       | ${'>=1.9.0'}
    ${'>=2.0.0'}          | ${'replace'}         | ${'2.0.0'}     | ${'1.9.0'}       | ${'>=1.9.0'}
    ${'1.0.0 >=1.0.0'}    | ${'replace'}         | ${'1.0.0'}     | ${'1.1.0'}       | ${'1.1.0 >=1.0.0'}
    ${'~1.0.0'}           | ${'replace'}         | ${'1.0.0'}     | ${'1.1.0'}       | ${null}
    ${'^1.0.0'}           | ${'replace'}         | ${'1.0.0'}     | ${'invalid'}     | ${null}
  `(
    'getNewValue("$currentValue", "$rangeStrategy", "$currentVersion", "$newVersion") === "$expected"',
    ({ currentValue, rangeStrategy, currentVersion, newVersion, expected }) => {
      expect(
        pub.getNewValue({
          currentValue,
          rangeStrategy,
          currentVersion,
          newVersion,
        }),
      ).toBe(expected);
    },
  );

  it.each`
    currentVersion     | newVersion         | expected
    ${'0.0.1'}         | ${'0.0.1'}         | ${false}
    ${'0.0.1'}         | ${'0.0.2'}         | ${false}
    ${'0.0.1'}         | ${'0.0.1+1'}       | ${false}
    ${'0.0.1'}         | ${'0.1.0'}         | ${true}
    ${'0.0.1'}         | ${'1.0.0'}         | ${true}
    ${'0.1.0'}         | ${'0.1.1'}         | ${false}
    ${'0.1.0'}         | ${'0.2.0'}         | ${true}
    ${'0.1.0'}         | ${'1.0.0'}         | ${true}
    ${'0.1.0'}         | ${'1.1.0'}         | ${true}
    ${'0.1.0-dev.1'}   | ${'0.1.0'}         | ${true}
    ${'0.1.0'}         | ${'0.1.1-dev.1'}   | ${true}
    ${'1.0.0-alpha.1'} | ${'1.0.0'}         | ${true}
    ${'1.0.0-alpha.1'} | ${'1.0.0-alpha.2'} | ${true}
    ${'1.0.0'}         | ${'2.0.0-alpha.1'} | ${true}
    ${'1.0.0'}         | ${'1.0.0'}         | ${false}
    ${'1.0.0'}         | ${'1.2.3'}         | ${false}
    ${'2.4.5'}         | ${'2.4.5+1'}       | ${false}
    ${'2.4.5+1'}       | ${'2.4.5+2'}       | ${false}
    ${'1.0.0'}         | ${'2.0.0'}         | ${true}
    ${'invalid'}       | ${'1.0.0'}         | ${true}
  `(
    'isBreaking("$currentVersion", "$newVersion") === $expected',
    ({ currentVersion, newVersion, expected }) => {
      expect(pub.isBreaking!(currentVersion, newVersion)).toBe(expected);
    },
  );
});
