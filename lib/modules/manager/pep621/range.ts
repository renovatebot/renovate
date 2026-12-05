import type { RangeStrategy } from '../../../types/index.ts';
import type { RangeConfig } from '../types.ts';

/**
 * Returns `replace` for `auto`, and the given range strategy otherwise.
 */
export function getRangeStrategy({
  rangeStrategy,
}: RangeConfig): RangeStrategy {
  if (rangeStrategy === 'auto') {
    return 'replace';
  }
  return rangeStrategy!;
}
