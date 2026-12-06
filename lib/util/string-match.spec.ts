import {
  anyMatchRegexOrGlobList,
  getRegexOrGlobPredicate,
  getRegexPredicate,
  matchRegexOrGlob,
  matchRegexOrGlobList,
} from './string-match.ts';

describe('util/string-match', () => {
  describe('matchRegexOrGlobList()', () => {
    it('returns false if empty patterns', () => {
      expect(matchRegexOrGlobList('test', [])).toBeFalse();
    });

    it('returns false if no match', () => {
      expect(matchRegexOrGlobList('test', ['/test2/'])).toBeFalse();
    });

    it('returns true if star', () => {
      expect(matchRegexOrGlobList('&&&', ['*'])).toBeTrue();
    });

    it('returns true if any match', () => {
      expect(matchRegexOrGlobList('test', ['test', '/test2/'])).toBeTrue();
    });

    it('returns true if one match with negative patterns', () => {
      expect(matchRegexOrGlobList('test', ['!/test2/'])).toBeTrue();
    });

    it('returns true if every match with negative patterns', () => {
      expect(matchRegexOrGlobList('test', ['!/test2/', '!/test3/'])).toBeTrue();
    });

    it('returns true if matching positive and negative patterns', () => {
      expect(matchRegexOrGlobList('test', ['test', '!/test3/'])).toBeTrue();
    });

    it('returns true case insensitive for glob', () => {
      expect(matchRegexOrGlobList('TEST', ['t*'])).toBeTrue();
    });

    it('returns true if matching every negative pattern (regex)', () => {
      expect(
        matchRegexOrGlobList('test', ['test', '!/test3/', '!/test4/']),
      ).toBeTrue();
    });

    it('returns false if not matching every negative pattern (regex)', () => {
      expect(matchRegexOrGlobList('test', ['!/test3/', '!/test/'])).toBeFalse();
    });

    it('returns true if matching every negative pattern (glob)', () => {
      expect(
        matchRegexOrGlobList('test', ['test', '!test3', '!test4']),
      ).toBeTrue();
    });

    it('returns false if not matching every negative pattern (glob)', () => {
      expect(matchRegexOrGlobList('test', ['!test3', '!te*'])).toBeFalse();
    });

    it.each`
      patterns                         | expected
      ${['!/test3/', 'other', 'test']} | ${true}
      ${['!/test3/', 'other']}         | ${false}
      ${['other', '!/te/', 'test']}    | ${false}
      ${['test', 'other', '!/te/']}    | ${false}
    `(
      'does not depend on the order of patterns: $patterns',
      ({ patterns, expected }) => {
        expect(matchRegexOrGlobList('test', patterns)).toBe(expected);
      },
    );
  });

  describe('anyMatchRegexOrGlobList()', () => {
    it('returns false if empty patterns', () => {
      expect(anyMatchRegexOrGlobList(['test'], [])).toBeFalse();
    });

    it('returns false if empty inputs', () => {
      expect(anyMatchRegexOrGlobList([], ['/test2/'])).toBeFalse();
    });

    it('returns true if both empty', () => {
      expect(anyMatchRegexOrGlobList([], [])).toBeFalse();
    });

    it('returns true if any match with positive', () => {
      expect(anyMatchRegexOrGlobList(['a', 'b'], ['b'])).toBeTrue();
    });

    it('returns true if any match with negative', () => {
      expect(anyMatchRegexOrGlobList(['a', 'b'], ['!b'])).toBeTrue();
    });
  });

  describe('getRegexPredicate()', () => {
    it('allows valid regex pattern', () => {
      expect(getRegexPredicate('/hello/')).not.toBeNull();
    });

    it('invalidates invalid regex pattern', () => {
      expect(getRegexPredicate('/^test\\d+$/m')).toBeNull();
    });

    it('allows the i flag in regex pattern', () => {
      expect(getRegexPredicate('/^test\\d+$/i')).not.toBeNull();
    });

    it('allows negative regex pattern', () => {
      expect(getRegexPredicate('!/^test\\d+$/i')).not.toBeNull();
    });

    it('does not allow non-regex input', () => {
      expect(getRegexPredicate('hello')).toBeNull();
    });

    it('reuses the predicate of a pattern', () => {
      const predicate = getRegexPredicate('/^cached$/');

      expect(getRegexPredicate('/^cached$/')).toBe(predicate);
      expect(predicate?.('cached')).toBeTrue();
    });

    it('reuses the result for non-regex input', () => {
      expect(getRegexPredicate('cached-glob')).toBeNull();
      expect(getRegexPredicate('cached-glob')).toBeNull();
    });
  });

  describe('getRegexOrGlobPredicate()', () => {
    it.each`
      pattern
      ${'/^cached$/i'}
      ${'cach*'}
    `('reuses the predicate of $pattern', ({ pattern }) => {
      const predicate = getRegexOrGlobPredicate(pattern);

      expect(getRegexOrGlobPredicate(pattern)).toBe(predicate);
      expect(predicate('CACHED')).toBeTrue();
      expect(predicate('other')).toBeFalse();
    });

    it.each`
      pattern
      ${'constructor'}
      ${'toString'}
      ${'__proto__'}
    `('treats $pattern as a glob pattern', ({ pattern }) => {
      const predicate = getRegexOrGlobPredicate(pattern);

      expect(getRegexOrGlobPredicate(pattern)).toBe(predicate);
      expect(predicate(pattern)).toBeTrue();
      expect(predicate('other')).toBeFalse();
    });
  });

  describe('matchRegexOrGlob()', () => {
    it('returns true if positive regex pattern matched', () => {
      expect(matchRegexOrGlob('test', '/test/')).toBeTrue();
    });

    it('returns true if negative regex is not matched', () => {
      expect(matchRegexOrGlob('test', '!/test3/')).toBeTrue();
    });

    it('returns false if negative pattern is matched', () => {
      expect(matchRegexOrGlob('test', '!/te/')).toBeFalse();
    });
  });
});
