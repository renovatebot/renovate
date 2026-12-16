import { parseRange } from 'semver-utils';
import type { RangeStrategy } from '../../../types/index.ts';
import type { RangeConfig } from '../types.ts';

export function getRangeStrategy(config: RangeConfig): RangeStrategy {
  const { currentValue, rangeStrategy } = config;
  if (rangeStrategy !== 'auto') {
    return rangeStrategy!;
  }
  // `replace` keeps only the upper bound of a range like `>=3.4.0 <3.6.0`,
  // but pub requires a lower bound (e.g. for the Dart SDK constraint)
  const isComplexRange = currentValue
    ? parseRange(currentValue).length > 1
    : false;
  return isComplexRange ? 'widen' : 'replace';
}
