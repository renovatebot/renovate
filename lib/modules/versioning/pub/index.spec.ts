import { api as pub } from './index.ts';

describe('modules/versioning/pub/index', () => {
  it.each`
    version            | expected
    ${'1.2.3'}         | ${true}
    ${'0.0.1-dev.1'}   | ${true}
    ${'1.2.3+build.1'} | ${true}
    ${'v1.2.3'}        | ${false}
    ${'01.2.3'}        | ${false}
    ${'1.2'}           | ${false}
    ${'=1.2.3'}        | ${false}
    ${'^1.2.3'}        | ${false}
    ${'any'}           | ${false}
    ${''}              | ${false}
    ${null}            | ${false}
    ${undefined}       | ${false}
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
  `(
    'isSingleVersion("$constraint") === $expected',
    ({ constraint, expected }) => {
      expect(pub.isSingleVersion(constraint)).toBe(expected);
    },
  );

  it.each`
    version          | range                 | expected
    ${'0.0.1'}       | ${'^0.0.0'}           | ${true}
    ${'0.0.2'}       | ${'^0.0.1'}           | ${true}
    ${'0.0.9'}       | ${'^0.0.1'}           | ${true}
    ${'0.1.0'}       | ${'^0.0.1'}           | ${false}
    ${'0.0.1'}       | ${'^0.0.1-dev.1'}     | ${true}
    ${'0.0.2'}       | ${'^0.0.1-dev.1'}     | ${true}
    ${'0.1.0-dev.1'} | ${'^0.0.1-dev.1'}     | ${false}
    ${'0.1.2'}       | ${'^0.1.0'}           | ${true}
    ${'0.2.0'}       | ${'^0.1.0'}           | ${false}
    ${'1.5.0'}       | ${'^1.2.3'}           | ${true}
    ${'2.0.0'}       | ${'^1.2.3'}           | ${false}
    ${'1.2.3'}       | ${'any'}              | ${true}
    ${'1.2.3'}       | ${'>=1.0.0 <2.0.0'}   | ${true}
    ${'1.2.3'}       | ${'> 1.0.0 <= 2.0.0'} | ${true}
    ${'1.2.3'}       | ${'>=1.0.0<2.0.0'}    | ${true}
    ${'2.0.0'}       | ${'>=1.0.0 <2.0.0'}   | ${false}
    ${'v1.2.3'}      | ${'^1.0.0'}           | ${false}
    ${'1.2.3'}       | ${'~1.2.0'}           | ${false}
  `(
    'matches("$version", "$range") === $expected',
    ({ version, range, expected }) => {
      expect(pub.matches(version, range)).toBe(expected);
    },
  );

  it.each`
    versions                             | range       | expected
    ${['0.0.1', '0.0.2', '0.1.0']}       | ${'^0.0.1'} | ${'0.0.2'}
    ${['0.1.0', '0.1.5', '0.2.0']}       | ${'^0.1.0'} | ${'0.1.5'}
    ${['1.0.0', '1.4.2', '2.0.0']}       | ${'^1.0.0'} | ${'1.4.2'}
    ${['0.1.0', '1.0.0', '2.3.4']}       | ${'any'}    | ${'2.3.4'}
    ${['0.0.1', '0.0.2-dev.1', '0.0.2']} | ${'^0.0.1'} | ${'0.0.2'}
    ${['1.0.0', '1.2.0']}                | ${'~1.0.0'} | ${null}
  `(
    'getSatisfyingVersion($versions, "$range") === "$expected"',
    ({ versions, range, expected }) => {
      expect(pub.getSatisfyingVersion(versions, range)).toBe(expected);
    },
  );

  it.each`
    versions                       | range       | expected
    ${['0.0.1', '0.0.2', '0.1.0']} | ${'^0.0.1'} | ${'0.0.1'}
    ${['0.0.2', '0.0.3', '0.1.0']} | ${'^0.0.1'} | ${'0.0.2'}
    ${['0.1.0', '1.0.0']}          | ${'any'}    | ${'0.1.0'}
    ${['1.0.0', '1.2.0']}          | ${'~1.0.0'} | ${null}
  `(
    'minSatisfyingVersion($versions, "$range") === "$expected"',
    ({ versions, range, expected }) => {
      expect(pub.minSatisfyingVersion(versions, range)).toBe(expected);
    },
  );

  it.each`
    version               | expected
    ${'any'}              | ${true}
    ${'  any  '}          | ${true}
    ${'^0.0.1'}           | ${true}
    ${'^ 0.0.1'}          | ${true}
    ${'^0.1.2'}           | ${true}
    ${'^1.2.3'}           | ${true}
    ${'>=1.0.0 <2.0.0'}   | ${true}
    ${'>= 1.0.0 < 2.0.0'} | ${true}
    ${'>=1.0.0<2.0.0'}    | ${true}
    ${'1.2.3'}            | ${true}
    ${'1.2.3+1'}          | ${true}
    ${''}                 | ${false}
    ${'   '}              | ${false}
    ${'invalid'}          | ${false}
    ${'01.2.3'}           | ${false}
    ${'>=01.2.3'}         | ${false}
    ${'>='}               | ${false}
    ${'v1.2.3'}           | ${false}
    ${'=1.2.3'}           | ${false}
    ${'~1.2.3'}           | ${false}
    ${'1.x'}              | ${false}
    ${'*'}                | ${false}
    ${'^1.0.0 || ^2.0.0'} | ${false}
    ${'^1.0.0 <2.0.0'}    | ${false}
    ${'1.0.0 - 2.0.0'}    | ${false}
    ${'1.2.3foo'}         | ${false}
  `('isValid("$version") === $expected', ({ version, expected }) => {
    expect(pub.isValid(version)).toBe(expected);
  });

  it.each`
    version     | range       | expected
    ${'0.0.1'}  | ${'^0.0.2'} | ${true}
    ${'0.0.2'}  | ${'^0.0.1'} | ${false}
    ${'0.9.0'}  | ${'^1.0.0'} | ${true}
    ${'0.0.1'}  | ${'any'}    | ${false}
    ${'v0.0.1'} | ${'^0.0.2'} | ${false}
    ${'0.0.1'}  | ${'~0.0.2'} | ${false}
  `(
    'isLessThanRange("$version", "$range") === $expected',
    ({ version, range, expected }) => {
      expect(pub.isLessThanRange?.(version, range)).toBe(expected);
    },
  );

  it.each`
    subRange    | superRange  | expected
    ${'^0.0.2'} | ${'^0.0.1'} | ${true}
    ${'^0.0.1'} | ${'^0.0.2'} | ${false}
    ${'^1.2.0'} | ${'^1.0.0'} | ${true}
    ${'^1.0.0'} | ${'any'}    | ${true}
    ${'~1.0.0'} | ${'^1.0.0'} | ${undefined}
    ${'^1.0.0'} | ${'~1.0.0'} | ${undefined}
  `(
    'subset("$subRange", "$superRange") === $expected',
    ({ subRange, superRange, expected }) => {
      expect(pub.subset?.(subRange, superRange)).toBe(expected);
    },
  );

  it.each`
    range1      | range2      | expected
    ${'^0.0.1'} | ${'^0.0.2'} | ${true}
    ${'^0.0.1'} | ${'^0.1.0'} | ${false}
    ${'^1.0.0'} | ${'any'}    | ${true}
    ${'~1.0.0'} | ${'^1.0.0'} | ${false}
    ${'^1.0.0'} | ${'~1.0.0'} | ${false}
  `(
    'intersects("$range1", "$range2") === $expected',
    ({ range1, range2, expected }) => {
      expect(pub.intersects?.(range1, range2)).toBe(expected);
    },
  );

  it.each`
    currentValue        | rangeStrategy        | currentVersion | newVersion | expected
    ${'any'}            | ${'bump'}            | ${'1.0.0'}     | ${'2.0.0'} | ${'any'}
    ${'any'}            | ${'replace'}         | ${'1.0.0'}     | ${'2.0.0'} | ${'any'}
    ${'^0.0.1'}         | ${'replace'}         | ${'0.0.1'}     | ${'0.0.2'} | ${'^0.0.1'}
    ${'^0.0.1'}         | ${'update-lockfile'} | ${'0.0.1'}     | ${'0.0.2'} | ${'^0.0.1'}
    ${'^0.0.1'}         | ${'bump'}            | ${'0.0.1'}     | ${'0.0.2'} | ${'^0.0.2'}
    ${'^0.0.1'}         | ${'replace'}         | ${'0.0.1'}     | ${'0.1.0'} | ${'^0.1.0'}
    ${'^0.1.0'}         | ${'replace'}         | ${'0.1.0'}     | ${'0.1.2'} | ${'^0.1.0'}
    ${'^0.1.0'}         | ${'replace'}         | ${'0.1.0'}     | ${'0.2.0'} | ${'^0.2.0'}
    ${'^1.0.0'}         | ${'bump'}            | ${'1.0.0'}     | ${'1.2.0'} | ${'^1.2.0'}
    ${'1.0.0'}          | ${'replace'}         | ${'1.0.0'}     | ${'1.1.0'} | ${'1.1.0'}
    ${'>=1.0.0 <2.0.0'} | ${'bump'}            | ${'1.0.0'}     | ${'2.0.0'} | ${'>=2.0.0 <3.0.0'}
    ${'~1.0.0'}         | ${'replace'}         | ${'1.0.0'}     | ${'1.1.0'} | ${null}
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
    ${'1.0.0'}         | ${'2.0.0'}         | ${true}
  `(
    'isBreaking("$currentVersion", "$newVersion") === $expected',
    ({ currentVersion, newVersion, expected }) => {
      expect(pub.isBreaking!(currentVersion, newVersion)).toBe(expected);
    },
  );
});
