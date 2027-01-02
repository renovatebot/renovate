import { isNonEmptyString } from '@sindresorhus/is';
import { parseRange } from 'semver-utils';
import type { RangeStrategy } from '../../../types/index.ts';
import type { RangeConfig } from '../types.ts';

export function getRangeStrategy(config: RangeConfig): RangeStrategy {
  const { currentValue, rangeStrategy } = config;
  if (rangeStrategy && rangeStrategy !== 'auto') {
    return rangeStrategy;
  }
  // `replace` drops the lower bound of a range like `>=3.4.0 <3.6.0`,
  // which pub requires
  const isComplexRange =
    isNonEmptyString(currentValue) && parseRange(currentValue).length > 1;
  return isComplexRange ? 'widen' : 'replace';
}
