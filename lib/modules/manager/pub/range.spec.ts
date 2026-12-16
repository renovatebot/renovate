import type { RangeStrategy } from '../../../types/index.ts';
import { getRangeStrategy } from './index.ts';

describe('modules/manager/pub/range', () => {
  it.each`
    rangeStrategy | currentValue          | expected
    ${'auto'}     | ${'>=3.4.0 <3.6.0'}   | ${'widen'}
    ${'auto'}     | ${'>= 3.4.0 < 3.6.0'} | ${'widen'}
    ${'auto'}     | ${'^1.2.3'}           | ${'replace'}
    ${'auto'}     | ${'1.2.3'}            | ${'replace'}
    ${'auto'}     | ${''}                 | ${'replace'}
    ${'auto'}     | ${undefined}          | ${'replace'}
    ${'bump'}     | ${'>=3.4.0 <3.6.0'}   | ${'bump'}
    ${'replace'}  | ${'>=3.4.0 <3.6.0'}   | ${'replace'}
    ${'pin'}      | ${'^1.2.3'}           | ${'pin'}
  `(
    'returns $expected for $rangeStrategy and "$currentValue"',
    ({
      rangeStrategy,
      currentValue,
      expected,
    }: {
      rangeStrategy: RangeStrategy;
      currentValue: string | undefined;
      expected: RangeStrategy;
    }) => {
      expect(getRangeStrategy({ rangeStrategy, currentValue })).toBe(expected);
    },
  );
});
