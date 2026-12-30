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
        { orgName: 'org' },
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

    it('matches a leading slash literally by default', () => {
      const [rule] = extractRulesFromCodeOwnersLines(['/docs/.* @alice']);

      expect(rule.match('docs/index.md')).toBeFalse();
    });

    it('strips a leading slash', () => {
      const rules = extractRulesFromCodeOwnersLines(
        ['/docs/.* @alice', '!/docs/.* @bob'],
        { stripLeadingSlash: true },
      );

      expect(rules.map((rule) => rule.match('docs/index.md'))).toEqual([
        true,
        false,
      ]);
    });

    it('does not support globs and sections by default', () => {
      const rules = extractRulesFromCodeOwnersLines([
        'docs/*.md @alice',
        '[Docs] @bob',
        'README',
      ]);

      expect(rules).toMatchObject([
        { pattern: 'docs/*.md', usernames: ['@alice'] },
        { pattern: '[Docs]', usernames: ['@bob'] },
      ]);
      expect(rules[0].match('docs/index.md')).toBeFalse();
    });

    it.each`
      pattern            | path                | expected
      ${'*.md'}          | ${'README.md'}      | ${true}
      ${'*.md'}          | ${'docs/index.md'}  | ${true}
      ${'*.md'}          | ${'READMEmd'}       | ${false}
      ${'!*.md'}         | ${'README.md'}      | ${false}
      ${'docs/*.md'}     | ${'docs/a/b.md'}    | ${true}
      ${'docs/*.md'}     | ${'src/docs/a.md'}  | ${false}
      ${'/docs/**'}      | ${'docs/a/b.md'}    | ${true}
      ${'*.?s'}          | ${'src/index.ts'}   | ${true}
      ${'*.{js,ts}'}     | ${'src/index.ts'}   | ${true}
      ${'*.{js,ts}'}     | ${'src/index.go'}   | ${false}
      ${'*,v}'}          | ${'file,v}'}        | ${true}
      ${'*.[jt]s'}       | ${'index.ts'}       | ${true}
      ${'*.[!jt]s'}      | ${'index.ts'}       | ${false}
      ${'*.[!jt]s'}      | ${'index.cs'}       | ${true}
      ${'*.[^j]s'}       | ${'index.js'}       | ${true}
      ${'*.[^j]s'}       | ${'index.ts'}       | ${false}
      ${'src/(a+b)/*'}   | ${'src/(a+b)/c.ts'} | ${true}
      ${'src/*\\\\.ts'}  | ${'src/a/index.ts'} | ${true}
      ${'src/*\\\\.ts'}  | ${'src/indexts'}    | ${false}
      ${'*.[\\\\]a]'}    | ${'file.]'}         | ${true}
      ${'src/.*\\\\.ts'} | ${'src/index.ts'}   | ${true}
      ${'src/.*\\\\.ts'} | ${'src/indexts'}    | ${false}
    `(
      'matches $pattern against $path: $expected',
      ({ pattern, path, expected }) => {
        const [rule] = extractRulesFromCodeOwnersLines([`${pattern} @alice`], {
          stripLeadingSlash: true,
          globsAndSections: true,
        });

        expect(rule.match(path)).toBe(expected);
      },
    );

    it('skips invalid globs', () => {
      expect(
        extractRulesFromCodeOwnersLines(['*[ @alice', '*.{js @alice'], {
          globsAndSections: true,
        }),
      ).toEqual([]);
    });

    it('applies the last matching rule of each section', () => {
      const rules = extractRulesFromCodeOwnersLines(
        [
          '*.md @global',
          '[Docs] @writer @org/docs',
          '*.md',
          'docs/api/* @api',
          'docs/other/* @other/team',
          '[Empty]',
          '*.md',
          '[Security]\t@security',
          '*',
          '[Docs] @editor',
          'docs/guide/*',
        ],
        { orgName: 'org', globsAndSections: true },
      );
      function ownersOf(path: string): string[] {
        return rules
          .filter((rule) => rule.match(path))
          .flatMap((rule) => rule.usernames);
      }

      expect(ownersOf('README.md')).toEqual([
        '@global',
        '@writer',
        'team:docs',
        '@security',
      ]);
      expect(ownersOf('docs/api/a.md')).toEqual([
        '@global',
        '@api',
        '@security',
      ]);
      expect(ownersOf('docs/other/a.md')).toEqual(['@global', '@security']);
      expect(ownersOf('docs/guide/a.md')).toEqual([
        '@global',
        '@security',
        '@editor',
      ]);
    });

    it('treats a slash prefixed character class as a rule', () => {
      const [rule] = extractRulesFromCodeOwnersLines(['/[a-z] @alice'], {
        stripLeadingSlash: true,
        globsAndSections: true,
      });

      expect(rule.match('a')).toBeTrue();
    });
  });
});
