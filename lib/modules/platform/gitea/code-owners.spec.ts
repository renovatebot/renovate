import {
  extractRulesFromCodeOwnersLines,
  tokenizeCodeOwnersLine,
} from './code-owners.ts';

describe('modules/platform/gitea/code-owners', () => {
  describe('tokenizeCodeOwnersLine', () => {
    it('splits on spaces and tabs', () => {
      expect(tokenizeCodeOwnersLine('  a\t@b   @c  ')).toEqual([
        'a',
        '@b',
        '@c',
      ]);
    });

    it('drops the escaping backslash', () => {
      expect(
        tokenizeCodeOwnersLine(String.raw`docs/my\ file\.md @a\#b`),
      ).toEqual(['docs/my file.md', '@a#b']);
    });

    it('stops at an unescaped comment', () => {
      expect(tokenizeCodeOwnersLine('a @b # @c')).toEqual(['a', '@b']);
    });

    it('returns no tokens for an empty line', () => {
      expect(tokenizeCodeOwnersLine('')).toEqual([]);
    });
  });

  describe('extractRulesFromCodeOwnersLines', () => {
    it('anchors the path regex', () => {
      const [rule] = extractRulesFromCodeOwnersLines(['src/.*\\.ts @alice']);

      expect(rule).toMatchObject({
        pattern: 'src/.*.ts',
        usernames: ['@alice'],
        score: 9,
      });
      expect(rule.match('src/index.ts')).toBeTrue();
      expect(rule.match('lib/src/index.ts')).toBeFalse();
      expect(rule.match('src/index.tsx')).toBeFalse();
    });

    it('negates paths starting with !', () => {
      const [rule] = extractRulesFromCodeOwnersLines(['!docs/.* @alice']);

      expect(rule.pattern).toBe('!docs/.*');
      expect(rule.score).toBe(7);
      expect(rule.match('src/index.ts')).toBeTrue();
      expect(rule.match('docs/index.md')).toBeFalse();
    });

    it('maps teams of the repository organization to team reviewers', () => {
      const [rule] = extractRulesFromCodeOwnersLines(
        ['.* @Org/devs org/ops @other/devs @a/b/c @alice @alice'],
        'org',
      );

      expect(rule.usernames).toEqual(['team:devs', 'team:ops', '@alice']);
    });

    it('drops teams when the repository has no organization', () => {
      const [rule] = extractRulesFromCodeOwnersLines(['.* @org/devs @alice']);

      expect(rule.usernames).toEqual(['@alice']);
    });

    it('skips lines without owners, with invalid regex or only dropped owners', () => {
      expect(
        extractRulesFromCodeOwnersLines([
          '.*',
          'src/( @alice',
          '.* @other/devs',
        ]),
      ).toEqual([]);
    });
  });
});
