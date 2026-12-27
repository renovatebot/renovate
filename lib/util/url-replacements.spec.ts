import { logger } from '~test/util.ts';
import type { UrlReplacement } from '../config/types.ts';
import {
  classifyUrlReplacements,
  getUrlReplacements,
} from './url-replacements.ts';

describe('util/url-replacements', () => {
  describe('classifyUrlReplacements', () => {
    it.each`
      rules
      ${undefined}
      ${null}
      ${[]}
    `('returns no rules for $rules', ({ rules }) => {
      expect(classifyUrlReplacements(rules)).toEqual({
        invalid: [],
        downgraded: [],
        chained: [],
        shadowed: [],
        active: [],
      });
    });

    it.each`
      matchUrlPrefix                 | replaceUrlPrefix                 | valid
      ${'https://repo.example.com/'} | ${'https://mirror.example.com/'} | ${true}
      ${'https://repo.example.com'}  | ${'https://mirror.example.com/'} | ${false}
      ${'https://repo.example.com/'} | ${'https://Mirror.example.com/'} | ${false}
      ${undefined}                   | ${'https://mirror.example.com/'} | ${false}
    `(
      'sorts $matchUrlPrefix -> $replaceUrlPrefix as valid=$valid',
      ({ matchUrlPrefix, replaceUrlPrefix, valid }) => {
        const rule = { matchUrlPrefix, replaceUrlPrefix };

        expect(classifyUrlReplacements([rule])).toEqual({
          invalid: valid ? [] : [rule],
          downgraded: [],
          chained: [],
          shadowed: [],
          active: valid ? [rule] : [],
        });
      },
    );

    it.each`
      rule
      ${null}
      ${'https://repo.example.com/'}
      ${['https://repo.example.com/']}
    `('sorts the entry $rule as invalid', ({ rule }) => {
      expect(classifyUrlReplacements([rule])).toMatchObject({
        invalid: [rule],
        active: [],
      });
    });

    it.each`
      otherMatchUrlPrefix                     | chained
      ${'https://mirror.example.com/'}        | ${true}
      ${'https://mirror.example.com/repo/'}   | ${true}
      ${'https://mirror.example.com/repo/a/'} | ${true}
      ${'https://mirror.example.com/other/'}  | ${false}
      ${'https://repo.example.com/maven2/'}   | ${false}
    `(
      'sorts a rule as chained=$chained for another rule matching $otherMatchUrlPrefix',
      ({ otherMatchUrlPrefix, chained }) => {
        const rule: UrlReplacement = {
          matchUrlPrefix: 'https://repo.example.com/',
          replaceUrlPrefix: 'https://mirror.example.com/repo/',
        };
        const other: UrlReplacement = {
          matchUrlPrefix: otherMatchUrlPrefix,
          replaceUrlPrefix: 'https://other.example.com/',
        };

        const res = classifyUrlReplacements([other, rule]);

        expect(res.chained).toEqual(chained ? [rule] : []);
        expect(res.active).toEqual(chained ? [other] : [other, rule]);
      },
    );

    it.each`
      earlierMatchUrlPrefix                  | shadowed
      ${'https://repo.example.com/'}         | ${true}
      ${'https://repo.example.com/maven/'}   | ${true}
      ${'https://repo.example.com/maven/a/'} | ${false}
      ${'https://other.example.com/'}        | ${false}
    `(
      'sorts a rule as shadowed=$shadowed for an earlier rule matching $earlierMatchUrlPrefix',
      ({ earlierMatchUrlPrefix, shadowed }) => {
        const earlier: UrlReplacement = {
          matchUrlPrefix: earlierMatchUrlPrefix,
          replaceUrlPrefix: 'https://other-mirror.example.com/',
        };
        const rule: UrlReplacement = {
          matchUrlPrefix: 'https://repo.example.com/maven/',
          replaceUrlPrefix: 'https://mirror.example.com/',
        };

        const res = classifyUrlReplacements([earlier, rule]);

        expect(res.shadowed).toEqual(shadowed ? [rule] : []);
        expect(res.active).toEqual(shadowed ? [earlier] : [earlier, rule]);
      },
    );

    it('does not sort the earlier rule as shadowed by a later one', () => {
      const first: UrlReplacement = {
        matchUrlPrefix: 'https://repo.example.com/maven/',
        replaceUrlPrefix: 'https://mirror.example.com/a/',
      };
      const second: UrlReplacement = {
        matchUrlPrefix: 'https://repo.example.com/',
        replaceUrlPrefix: 'https://mirror.example.com/b/',
      };

      expect(classifyUrlReplacements([first, second])).toEqual({
        invalid: [],
        downgraded: [],
        chained: [],
        shadowed: [],
        active: [first, second],
      });
    });

    it('drops the chained rules before it looks for shadowed rules', () => {
      const a: UrlReplacement = {
        matchUrlPrefix: 'https://a.example.com/',
        replaceUrlPrefix: 'https://b.example.com/x/',
      };
      const b: UrlReplacement = {
        matchUrlPrefix: 'https://b.example.com/',
        replaceUrlPrefix: 'https://m.example.com/',
      };
      const c: UrlReplacement = {
        matchUrlPrefix: 'https://a.example.com/sub/',
        replaceUrlPrefix: 'https://n.example.com/',
      };

      expect(classifyUrlReplacements([a, b, c])).toEqual({
        invalid: [],
        downgraded: [],
        chained: [a],
        shadowed: [],
        active: [b, c],
      });
    });

    it('drops a Maven Central rule whose mirror another rule rewrites to a second mirror', () => {
      const central: UrlReplacement = {
        matchUrlPrefix: 'https://repo.maven.apache.org/maven2/',
        replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
      };
      const mirror: UrlReplacement = {
        matchUrlPrefix: 'https://mirror.example.com/',
        replaceUrlPrefix: 'https://mirror2.example.com/',
      };

      expect(classifyUrlReplacements([central, mirror])).toEqual({
        invalid: [],
        downgraded: [],
        chained: [central],
        shadowed: [],
        active: [mirror],
      });
    });

    it.each`
      replaceUrlPrefix
      ${'https://nexus.example.com/repository/maven-public/'}
      ${'https://nexus.example.com/'}
      ${'https://nexus.example.com/repository/'}
    `(
      'sorts a rule rewriting to $replaceUrlPrefix within its own matchUrlPrefix as chained',
      ({ replaceUrlPrefix }) => {
        const rule: UrlReplacement = {
          matchUrlPrefix: 'https://nexus.example.com/repository/',
          replaceUrlPrefix,
        };

        expect(classifyUrlReplacements([rule])).toEqual({
          invalid: [],
          downgraded: [],
          chained: [rule],
          shadowed: [],
          active: [],
        });
      },
    );

    it('sorts a rule rewriting to its own matchUrlPrefix as chained', () => {
      const rule: UrlReplacement = {
        matchUrlPrefix: 'https://repo.example.com/',
        replaceUrlPrefix: 'https://repo.example.com/',
      };

      expect(classifyUrlReplacements([rule]).chained).toEqual([rule]);
    });

    it.each`
      matchUrlPrefix                 | replaceUrlPrefix                 | downgraded
      ${'https://repo.example.com/'} | ${'http://mirror.example.com/'}  | ${true}
      ${'https://repo.example.com/'} | ${'https://mirror.example.com/'} | ${false}
      ${'http://repo.example.com/'}  | ${'http://mirror.example.com/'}  | ${false}
      ${'http://repo.example.com/'}  | ${'https://mirror.example.com/'} | ${false}
    `(
      'sorts $matchUrlPrefix -> $replaceUrlPrefix as downgraded=$downgraded',
      ({ matchUrlPrefix, replaceUrlPrefix, downgraded }) => {
        const rule: UrlReplacement = { matchUrlPrefix, replaceUrlPrefix };

        expect(classifyUrlReplacements([rule])).toEqual({
          invalid: [],
          downgraded: downgraded ? [rule] : [],
          chained: [],
          shadowed: [],
          active: downgraded ? [] : [rule],
        });
      },
    );

    it('sorts several rules', () => {
      const invalid = {
        matchUrlPrefix: 'https://dl.example.com',
        replaceUrlPrefix: 'https://mirror.example.com/dl/',
      };
      const central: UrlReplacement = {
        matchUrlPrefix: 'https://repo.maven.apache.org/maven2/',
        replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
      };
      const central1: UrlReplacement = {
        matchUrlPrefix: 'https://repo1.maven.org/maven2/',
        replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
      };
      const centralApache: UrlReplacement = {
        matchUrlPrefix: 'https://repo.maven.apache.org/maven2/org/apache/',
        replaceUrlPrefix: 'https://mirror.example.com/maven-apache/',
      };
      const chained: UrlReplacement = {
        matchUrlPrefix: 'https://repo.example.com/',
        replaceUrlPrefix: 'https://repo1.maven.org/maven2/',
      };

      expect(
        classifyUrlReplacements([
          invalid,
          central,
          central1,
          centralApache,
          chained,
        ]),
      ).toEqual({
        invalid: [invalid],
        downgraded: [],
        chained: [chained],
        shadowed: [centralApache],
        active: [central, central1],
      });
    });
  });

  describe('getUrlReplacements', () => {
    it('returns an empty list without rules', () => {
      expect(getUrlReplacements(undefined)).toBeEmptyArray();
      expect(logger.logger.once.warn).not.toHaveBeenCalled();
    });

    it('returns the active rules and warns once about each dropped rule', () => {
      const invalid = {
        matchUrlPrefix: 'https://dl.example.com',
        replaceUrlPrefix: 'https://mirror.example.com/dl/',
      };
      const central: UrlReplacement = {
        matchUrlPrefix: 'https://repo.maven.apache.org/maven2/',
        replaceUrlPrefix: 'https://mirror.example.com/maven-public/',
      };
      const mirror: UrlReplacement = {
        matchUrlPrefix: 'https://mirror.example.com/',
        replaceUrlPrefix: 'https://mirror2.example.com/',
      };
      const shadowed: UrlReplacement = {
        matchUrlPrefix: 'https://mirror.example.com/maven-public/',
        replaceUrlPrefix: 'https://mirror3.example.com/',
      };

      const downgraded: UrlReplacement = {
        matchUrlPrefix: 'https://repo.example.com/',
        replaceUrlPrefix: 'http://mirror4.example.com/',
      };

      expect(
        getUrlReplacements([invalid, downgraded, central, mirror, shadowed]),
      ).toEqual([mirror]);
      expect(logger.logger.once.warn).toHaveBeenCalledTimes(4);
      expect(logger.logger.once.warn).toHaveBeenCalledWith(
        { rule: downgraded },
        'urlReplacements: ignoring a rule which rewrites an https URL to an http URL',
      );
      expect(logger.logger.once.warn).toHaveBeenCalledWith(
        { rule: invalid },
        'urlReplacements: ignoring an invalid rule',
      );
      expect(logger.logger.once.warn).toHaveBeenCalledWith(
        { rule: central },
        'urlReplacements: ignoring a rule whose replaceUrlPrefix overlaps a matchUrlPrefix',
      );
      expect(logger.logger.once.warn).toHaveBeenCalledWith(
        { rule: shadowed },
        'urlReplacements: ignoring a rule whose matchUrlPrefix an earlier rule matches',
      );
    });
  });
});
