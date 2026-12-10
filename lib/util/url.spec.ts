import { logger } from '../logger/index.ts';
import {
  containsUrlCredentials,
  createURLFromHostOrURL,
  ensurePathPrefix,
  ensureTrailingSlash,
  getQueryString,
  hasUrlCredentials,
  isHttpUrl,
  isUserinfoPlaceholder,
  joinUrlParts,
  massageHostUrl,
  parseLinkHeader,
  parseUrl,
  replaceUrlPath,
  resolveBaseUrl,
  resolveSameOriginUrl,
  stripUrlCredentials,
  trimSlashes,
  trimTrailingSlash,
  withoutUrlCredentials,
} from './url.ts';

describe('util/url', () => {
  describe('parseLinkHeader', () => {
    it('returns null for empty input', () => {
      expect(parseLinkHeader(null)).toBeNull();
      expect(parseLinkHeader(undefined)).toBeNull();
      expect(parseLinkHeader('')).toBeNull();
    });

    it('returns null and warns for headers over 2000 characters', () => {
      const header = `<https://example.com/?page=2>; rel="next"; x="${'a'.repeat(2000)}"`;
      expect(parseLinkHeader(header)).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        { linkHeader: header },
        'Link header too long.',
      );
    });

    it('parses GitHub headers', () => {
      expect(
        parseLinkHeader(
          '<https://api.github.com/repositories/1/tags?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/tags?per_page=100&page=5>; rel="last"',
        ),
      ).toStrictEqual({
        next: {
          page: '2',
          per_page: '100',
          rel: 'next',
          url: 'https://api.github.com/repositories/1/tags?per_page=100&page=2',
        },
        last: {
          page: '5',
          per_page: '100',
          rel: 'last',
          url: 'https://api.github.com/repositories/1/tags?per_page=100&page=5',
        },
      });
      expect(
        parseLinkHeader(
          '<https://api.github.com/repositories/1/tags?per_page=100&page=1>; rel="prev", <https://api.github.com/repositories/1/tags?per_page=100&page=1>; rel="first"',
        ),
      ).toStrictEqual({
        prev: {
          page: '1',
          per_page: '100',
          rel: 'prev',
          url: 'https://api.github.com/repositories/1/tags?per_page=100&page=1',
        },
        first: {
          page: '1',
          per_page: '100',
          rel: 'first',
          url: 'https://api.github.com/repositories/1/tags?per_page=100&page=1',
        },
      });
    });

    it('parses GitLab headers', () => {
      expect(
        parseLinkHeader(
          '<https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=2&per_page=100&sort=desc>; rel="next", <https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=1&per_page=100&sort=desc>; rel="first", <https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=3&per_page=100&sort=desc>; rel="last"',
        ),
      ).toStrictEqual({
        next: {
          id: '1',
          order_by: 'released_at',
          page: '2',
          per_page: '100',
          sort: 'desc',
          rel: 'next',
          url: 'https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=2&per_page=100&sort=desc',
        },
        first: {
          id: '1',
          order_by: 'released_at',
          page: '1',
          per_page: '100',
          sort: 'desc',
          rel: 'first',
          url: 'https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=1&per_page=100&sort=desc',
        },
        last: {
          id: '1',
          order_by: 'released_at',
          page: '3',
          per_page: '100',
          sort: 'desc',
          rel: 'last',
          url: 'https://gitlab.com/api/v4/projects/1/releases?id=1&order_by=released_at&page=3&per_page=100&sort=desc',
        },
      });
    });

    it('parses Gitea and Forgejo headers', () => {
      expect(
        parseLinkHeader(
          '<https://gitea.example.com/api/v1/repos/o/r/tags?limit=50&page=2>; rel="next",<https://gitea.example.com/api/v1/repos/o/r/tags?limit=50&page=4>; rel="last"',
        ),
      ).toStrictEqual({
        next: {
          limit: '50',
          page: '2',
          rel: 'next',
          url: 'https://gitea.example.com/api/v1/repos/o/r/tags?limit=50&page=2',
        },
        last: {
          limit: '50',
          page: '4',
          rel: 'last',
          url: 'https://gitea.example.com/api/v1/repos/o/r/tags?limit=50&page=4',
        },
      });
    });

    it('parses Docker registry headers with relative URLs', () => {
      expect(
        parseLinkHeader('</v2/x/tags/list?n=100&last=1.0>; rel="next"'),
      ).toStrictEqual({
        next: {
          n: '100',
          last: '1.0',
          rel: 'next',
          url: '/v2/x/tags/list?n=100&last=1.0',
        },
      });
    });

    it('ignores the trailing separator sent by Docker registries', () => {
      expect(
        parseLinkHeader('</v2/x/tags/list?n=100&last=1.0>; rel="next", '),
      ).toStrictEqual({
        next: {
          n: '100',
          last: '1.0',
          rel: 'next',
          url: '/v2/x/tags/list?n=100&last=1.0',
        },
      });
    });

    it('creates one entry per rel in a multi-rel entry', () => {
      expect(
        parseLinkHeader('<https://example.com/?page=2>; rel="next last"'),
      ).toStrictEqual({
        next: {
          page: '2',
          rel: 'next',
          url: 'https://example.com/?page=2',
        },
        last: {
          page: '2',
          rel: 'last',
          url: 'https://example.com/?page=2',
        },
      });
    });

    it('supports quoted and unquoted values', () => {
      expect(
        parseLinkHeader(
          '<https://example.com/a>; rel=next; title="A title", <https://example.com/b>; rel="prev"; type=text/html',
        ),
      ).toStrictEqual({
        next: {
          rel: 'next',
          title: 'A title',
          url: 'https://example.com/a',
        },
        prev: {
          rel: 'prev',
          type: 'text/html',
          url: 'https://example.com/b',
        },
      });
    });

    it('tolerates whitespace around separators', () => {
      expect(
        parseLinkHeader(
          '<https://example.com/?page=2> ; rel="next" ;  title="x" ,  <https://example.com/?page=1>;rel="prev"',
        ),
      ).toStrictEqual({
        next: {
          page: '2',
          rel: 'next',
          title: 'x',
          url: 'https://example.com/?page=2',
        },
        prev: {
          page: '1',
          rel: 'prev',
          url: 'https://example.com/?page=1',
        },
      });
    });

    it('skips entries without a rel', () => {
      expect(
        parseLinkHeader(
          '<https://example.com/a>; title="x", <https://example.com/b>; rel="next"',
        ),
      ).toStrictEqual({
        next: { rel: 'next', url: 'https://example.com/b' },
      });
    });

    it('decodes repeated query keys, plus signs and percent escapes', () => {
      expect(
        parseLinkHeader(
          '<https://example.com/?tag=a&tag=b&tag=c&q=x+y&p=%C3%A4%20z>; rel="next"',
        ),
      ).toStrictEqual({
        next: {
          tag: ['a', 'b', 'c'],
          q: 'x y',
          p: 'ä z',
          rel: 'next',
          url: 'https://example.com/?tag=a&tag=b&tag=c&q=x+y&p=%C3%A4%20z',
        },
      });
      expect(
        parseLinkHeader(
          '<https://example.com/?bad=%zz&half=%4&empty=&flag&=v>; rel="next"',
        ),
      ).toStrictEqual({
        next: {
          bad: '%zz',
          half: '%4',
          empty: '',
          flag: '',
          '': 'v',
          rel: 'next',
          url: 'https://example.com/?bad=%zz&half=%4&empty=&flag&=v',
        },
      });
    });

    it('does not recognize a key with trailing whitespace', () => {
      expect(
        parseLinkHeader('<https://example.com/?page=2>; rel = "next"'),
      ).toStrictEqual({});
      expect(
        parseLinkHeader('<https://example.com/?page=2>; REL="next"'),
      ).toStrictEqual({});
      expect(
        parseLinkHeader('<https://example.com/a>; rel=next=prev'),
      ).toStrictEqual({});
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next">; x=1'),
      ).toStrictEqual({
        next: { rel: 'next', x: '1', url: 'https://example.com/a' },
      });
    });

    it('keeps trailing whitespace of unquoted values', () => {
      expect(
        parseLinkHeader('<https://example.com/?page=2>; rel=next '),
      ).toStrictEqual({
        next: { page: '2', rel: 'next', url: 'https://example.com/?page=2' },
        '': { page: '2', rel: '', url: 'https://example.com/?page=2' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel=next ; title="x"'),
      ).toStrictEqual({
        next: { rel: 'next', title: 'x', url: 'https://example.com/a' },
        '': { rel: '', title: 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="a b "'),
      ).toStrictEqual({
        a: { rel: 'a', url: 'https://example.com/a' },
        b: { rel: 'b', url: 'https://example.com/a' },
        '': { rel: '', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="a  b"'),
      ).toStrictEqual({
        a: { rel: 'a', url: 'https://example.com/a' },
        b: { rel: 'b', url: 'https://example.com/a' },
      });
    });

    it('handles whitespace around and inside rel values', () => {
      expect(
        parseLinkHeader('<https://example.com/?page=2>; rel=" next"'),
      ).toStrictEqual({
        '': { page: '2', rel: '', url: 'https://example.com/?page=2' },
        next: { page: '2', rel: 'next', url: 'https://example.com/?page=2' },
      });
      expect(
        parseLinkHeader('<https://example.com/?page=2>; rel= next'),
      ).toStrictEqual({
        next: { page: '2', rel: 'next', url: 'https://example.com/?page=2' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel=\t"a"'),
      ).toStrictEqual({ a: { rel: 'a', url: 'https://example.com/a' } });
      expect(parseLinkHeader('<https://example.com/a>; rel= ""')).toStrictEqual(
        { '': { rel: '', url: 'https://example.com/a' } },
      );
    });

    it('drops entries without a closing angle bracket or without params', () => {
      expect(parseLinkHeader('<https://example.com/a>')).toStrictEqual({});
      expect(
        parseLinkHeader('https://example.com/a; rel="next"'),
      ).toStrictEqual({});
      expect(
        parseLinkHeader(
          '<https://example.com/a>; rel="next", <https://example.com/b>',
        ),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader(',<https://example.com/a>; rel="next"'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
    });

    it('accepts a missing opening angle bracket', () => {
      expect(
        parseLinkHeader('https://example.com/a>; rel="next"'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
    });

    it('ignores params without an equals sign', () => {
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; foo; bar="x"'),
      ).toStrictEqual({
        next: { rel: 'next', bar: 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; "="'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; ""'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
    });

    it('splits the key at the last equals sign that has a value', () => {
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a=b=c; d="e=f"'),
      ).toStrictEqual({
        next: {
          rel: 'next',
          'a=b': 'c',
          'd="e': 'f',
          url: 'https://example.com/a',
        },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a==b'),
      ).toStrictEqual({
        next: { rel: 'next', 'a=': 'b', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a=="b"'),
      ).toStrictEqual({
        next: { rel: 'next', 'a=': 'b', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a="b" =c'),
      ).toStrictEqual({
        next: { rel: 'next', 'a="b" ': 'c', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a="" ="c"'),
      ).toStrictEqual({
        next: { rel: 'next', 'a="" ': 'c', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; a=b"'),
      ).toStrictEqual({
        next: { rel: 'next', a: 'b', url: 'https://example.com/a' },
      });
    });

    it('handles empty values', () => {
      expect(parseLinkHeader('<https://example.com/a>; rel=""')).toStrictEqual(
        {},
      );
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; x=""'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; ='),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; =='),
      ).toStrictEqual({
        next: { rel: 'next', ' ': '=', url: 'https://example.com/a' },
      });
    });

    it('handles whitespace-only keys', () => {
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next";   =x'),
      ).toStrictEqual({
        next: { rel: 'next', ' ': 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; =x'),
      ).toStrictEqual({
        next: { rel: 'next', ' ': 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next";\t=x'),
      ).toStrictEqual({
        next: { rel: 'next', '\t': 'x', url: 'https://example.com/a' },
      });
    });

    it('stops values at a double quote', () => {
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next" "x"'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; title="x"y"'),
      ).toStrictEqual({
        next: { rel: 'next', title: 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; title="a,b"'),
      ).toStrictEqual({
        next: { rel: 'next', title: 'a,b', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; x=\'y\''),
      ).toStrictEqual({
        next: { rel: 'next', x: "'y'", url: 'https://example.com/a' },
      });
    });

    it('uses the last of repeated params', () => {
      expect(
        parseLinkHeader('<https://example.com/a>;rel=a;rel=b'),
      ).toStrictEqual({ b: { rel: 'b', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; rel2="x"'),
      ).toStrictEqual({
        next: { rel: 'next', rel2: 'x', url: 'https://example.com/a' },
      });
    });

    it('takes the query before a fragment', () => {
      expect(
        parseLinkHeader('<https://example.com/a?b=1#frag>; rel="next"'),
      ).toStrictEqual({
        next: { b: '1', rel: 'next', url: 'https://example.com/a?b=1#frag' },
      });
      expect(
        parseLinkHeader('<https://example.com/a#frag?b=1>; rel="next"'),
      ).toStrictEqual({
        next: { rel: 'next', url: 'https://example.com/a#frag?b=1' },
      });
      expect(
        parseLinkHeader('<https://example.com/a?b=1&c=2#f?d=3>; rel="next"'),
      ).toStrictEqual({
        next: {
          b: '1',
          c: '2',
          rel: 'next',
          url: 'https://example.com/a?b=1&c=2#f?d=3',
        },
      });
    });

    it('parses relative URLs', () => {
      expect(parseLinkHeader('<../a?b=1>; rel="next"')).toStrictEqual({
        next: { b: '1', rel: 'next', url: '../a?b=1' },
      });
      expect(parseLinkHeader('<a?b=1>; rel="next"')).toStrictEqual({
        next: { b: '1', rel: 'next', url: 'a?b=1' },
      });
      expect(parseLinkHeader('</a?b>; rel="next"')).toStrictEqual({
        next: { b: '', rel: 'next', url: '/a?b' },
      });
      expect(parseLinkHeader('</a?>; rel="next"')).toStrictEqual({
        next: { rel: 'next', url: '/a?' },
      });
      expect(parseLinkHeader('</a?b=1&=2&c>; rel="next"')).toStrictEqual({
        next: { b: '1', '': '2', c: '', rel: 'next', url: '/a?b=1&=2&c' },
      });
      expect(parseLinkHeader('<  /a?b=1 >; rel="next"')).toStrictEqual({
        next: { b: '1', rel: 'next', url: '  /a?b=1 ' },
      });
    });

    it('handles separators between entries', () => {
      expect(
        parseLinkHeader(
          '<https://example.com/a>; rel="next",\n<https://example.com/b>; rel="last"',
        ),
      ).toStrictEqual({
        next: { rel: 'next', url: 'https://example.com/a' },
        last: { rel: 'last', url: 'https://example.com/b' },
      });
      expect(parseLinkHeader('<a>; rel="x", <a>; rel="x y"')).toStrictEqual({
        x: { rel: 'x', url: 'a' },
        y: { rel: 'y', url: 'a' },
      });
      expect(
        parseLinkHeader(
          '<https://example.com/a>; rel="next"; title="x" ,\t <https://example.com/b>; rel="last"',
        ),
      ).toStrictEqual({
        next: { rel: 'next', title: 'x', url: 'https://example.com/a' },
        last: { rel: 'last', url: 'https://example.com/b' },
      });
      expect(
        parseLinkHeader('</v2/x/tags/list?n=100&last=1.0>; rel="next", '),
      ).toStrictEqual({
        next: {
          n: '100',
          last: '1.0',
          rel: 'next',
          url: '/v2/x/tags/list?n=100&last=1.0',
        },
      });
    });

    it('ends the parameters at a line terminator', () => {
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"\n; title="x"'),
      ).toStrictEqual({ next: { rel: 'next', url: 'https://example.com/a' } });
      expect(
        parseLinkHeader('<https://example.com/a>; rel="next"; title="x"\r\n'),
      ).toStrictEqual({
        next: { rel: 'next', title: 'x', url: 'https://example.com/a' },
      });
      expect(
        parseLinkHeader('<https://example.com/a>; title="x"\n; rel="next"'),
      ).toStrictEqual({});
    });

    it('takes rel from the query string', () => {
      expect(
        parseLinkHeader('<https://example.com/?rel=next&page=2>; title="x"'),
      ).toStrictEqual({
        next: {
          rel: 'next',
          page: '2',
          title: 'x',
          url: 'https://example.com/?rel=next&page=2',
        },
      });
      expect(
        parseLinkHeader('<https://example.com/?rel=next>; rel="prev"'),
      ).toStrictEqual({
        prev: { rel: 'prev', url: 'https://example.com/?rel=next' },
      });
    });

    it('parses headers of exactly 2000 characters', () => {
      const header = `<https://example.com/?page=2>; rel="next"; x="${'a'.repeat(1953)}"`;
      expect(header).toHaveLength(2000);
      expect(parseLinkHeader(header)).toStrictEqual({
        next: {
          page: '2',
          rel: 'next',
          x: 'a'.repeat(1953),
          url: 'https://example.com/?page=2',
        },
      });
    });
  });

  it.each`
    baseUrl                 | x                       | result
    ${'http://foo.io'}      | ${''}                   | ${'http://foo.io'}
    ${'http://foo.io/'}     | ${''}                   | ${'http://foo.io'}
    ${'http://foo.io'}      | ${'/'}                  | ${'http://foo.io/'}
    ${'http://foo.io/'}     | ${'/'}                  | ${'http://foo.io/'}
    ${'http://foo.io'}      | ${'/aaa'}               | ${'http://foo.io/aaa'}
    ${'http://foo.io'}      | ${'aaa'}                | ${'http://foo.io/aaa'}
    ${'http://foo.io/'}     | ${'/aaa'}               | ${'http://foo.io/aaa'}
    ${'http://foo.io/'}     | ${'aaa'}                | ${'http://foo.io/aaa'}
    ${'http://foo.io'}      | ${'/aaa/'}              | ${'http://foo.io/aaa/'}
    ${'http://foo.io'}      | ${'aaa/'}               | ${'http://foo.io/aaa/'}
    ${'http://foo.io/'}     | ${'/aaa/'}              | ${'http://foo.io/aaa/'}
    ${'http://foo.io/'}     | ${'aaa/'}               | ${'http://foo.io/aaa/'}
    ${'http://foo.io/aaa'}  | ${'/bbb'}               | ${'http://foo.io/aaa/bbb'}
    ${'http://foo.io/aaa'}  | ${'bbb'}                | ${'http://foo.io/aaa/bbb'}
    ${'http://foo.io/aaa/'} | ${'/bbb'}               | ${'http://foo.io/aaa/bbb'}
    ${'http://foo.io/aaa/'} | ${'bbb'}                | ${'http://foo.io/aaa/bbb'}
    ${'http://foo.io/aaa'}  | ${'/bbb/'}              | ${'http://foo.io/aaa/bbb/'}
    ${'http://foo.io/aaa'}  | ${'bbb/'}               | ${'http://foo.io/aaa/bbb/'}
    ${'http://foo.io/aaa/'} | ${'/bbb/'}              | ${'http://foo.io/aaa/bbb/'}
    ${'http://foo.io/aaa/'} | ${'bbb/'}               | ${'http://foo.io/aaa/bbb/'}
    ${'http://foo.io'}      | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/'}     | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/aaa'}  | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/aaa/'} | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io'}      | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/'}     | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/aaa'}  | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/aaa/'} | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io'}      | ${'aaa?bbb=z'}          | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io'}      | ${'/aaa?bbb=z'}         | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io/'}     | ${'aaa?bbb=z'}          | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io/'}     | ${'/aaa?bbb=z'}         | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io'}      | ${'aaa/?bbb=z'}         | ${'http://foo.io/aaa/?bbb=z'}
  `('$baseUrl + $x => $result', ({ baseUrl, x, result }) => {
    expect(resolveBaseUrl(baseUrl, x)).toBe(result);
  });

  it.each`
    baseUrl                 | x                       | result
    ${'http://foo.io'}      | ${''}                   | ${'http://foo.io'}
    ${'http://foo.io/'}     | ${''}                   | ${'http://foo.io'}
    ${'http://foo.io'}      | ${'/'}                  | ${'http://foo.io/'}
    ${'http://foo.io/'}     | ${'/'}                  | ${'http://foo.io/'}
    ${'http://foo.io'}      | ${'/aaa'}               | ${'http://foo.io/aaa'}
    ${'http://foo.io'}      | ${'aaa'}                | ${'http://foo.io/aaa'}
    ${'http://foo.io/'}     | ${'/aaa'}               | ${'http://foo.io/aaa'}
    ${'http://foo.io/'}     | ${'aaa'}                | ${'http://foo.io/aaa'}
    ${'http://foo.io'}      | ${'/aaa/'}              | ${'http://foo.io/aaa/'}
    ${'http://foo.io'}      | ${'aaa/'}               | ${'http://foo.io/aaa/'}
    ${'http://foo.io/'}     | ${'/aaa/'}              | ${'http://foo.io/aaa/'}
    ${'http://foo.io/'}     | ${'aaa/'}               | ${'http://foo.io/aaa/'}
    ${'http://foo.io/aaa'}  | ${'/bbb'}               | ${'http://foo.io/bbb'}
    ${'http://foo.io/aaa'}  | ${'bbb'}                | ${'http://foo.io/bbb'}
    ${'http://foo.io/aaa/'} | ${'/bbb'}               | ${'http://foo.io/bbb'}
    ${'http://foo.io/aaa/'} | ${'bbb'}                | ${'http://foo.io/bbb'}
    ${'http://foo.io/aaa'}  | ${'/bbb/'}              | ${'http://foo.io/bbb/'}
    ${'http://foo.io/aaa'}  | ${'bbb/'}               | ${'http://foo.io/bbb/'}
    ${'http://foo.io/aaa/'} | ${'/bbb/'}              | ${'http://foo.io/bbb/'}
    ${'http://foo.io/aaa/'} | ${'bbb/'}               | ${'http://foo.io/bbb/'}
    ${'http://foo.io'}      | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/'}     | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/aaa'}  | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io/aaa/'} | ${'http://bar.io/bbb'}  | ${'http://bar.io/bbb'}
    ${'http://foo.io'}      | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/'}     | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/aaa'}  | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io/aaa/'} | ${'http://bar.io/bbb/'} | ${'http://bar.io/bbb/'}
    ${'http://foo.io'}      | ${'aaa?bbb=z'}          | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io'}      | ${'/aaa?bbb=z'}         | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io/'}     | ${'aaa?bbb=z'}          | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io/'}     | ${'/aaa?bbb=z'}         | ${'http://foo.io/aaa?bbb=z'}
    ${'http://foo.io'}      | ${'aaa/?bbb=z'}         | ${'http://foo.io/aaa/?bbb=z'}
  `('replaceUrlPath("$baseUrl", "$x") => $result', ({ baseUrl, x, result }) => {
    expect(replaceUrlPath(baseUrl, x)).toBe(result);
    expect(replaceUrlPath(parseUrl(baseUrl)!, x)).toBe(result);
  });

  it('getQueryString', () => {
    expect(getQueryString({ a: 1, b: [1, 2] })).toBe('a=1&b=1&b=2');
  });

  it('validates http-based URLs', () => {
    expect(isHttpUrl(undefined)).toBeFalse();
    expect(isHttpUrl('')).toBeFalse();
    expect(isHttpUrl(null)).toBeFalse();
    expect(isHttpUrl('foo')).toBeFalse();
    expect(isHttpUrl('ssh://github.com')).toBeFalse();
    expect(isHttpUrl('http://github.com')).toBeTrue();
    expect(isHttpUrl('https://github.com')).toBeTrue();
    expect(isHttpUrl(parseUrl('https://github.com')!)).toBeTrue();
  });

  it('parses URL', () => {
    expect(parseUrl(null)).toBeNull();
    expect(parseUrl(undefined)).toBeNull();

    const url = parseUrl('https://github.com/renovatebot/renovate');
    expect(url?.protocol).toBe('https:');
    expect(url?.host).toBe('github.com');
    expect(url?.pathname).toBe('/renovatebot/renovate');
    expect(parseUrl(url)).toBe(url);
  });

  it('trimTrailingSlash', () => {
    expect(trimTrailingSlash('foo')).toBe('foo');
    expect(trimTrailingSlash('/foo/bar')).toBe('/foo/bar');
    expect(trimTrailingSlash('foo/')).toBe('foo');
    expect(trimTrailingSlash('foo//////')).toBe('foo');
  });

  it('trimSlashes', () => {
    expect(trimSlashes('foo')).toBe('foo');
    expect(trimSlashes('/foo')).toBe('foo');
    expect(trimSlashes('foo/')).toBe('foo');
    expect(trimSlashes('//////foo//////')).toBe('foo');
    expect(trimSlashes('foo/bar')).toBe('foo/bar');
    expect(trimSlashes('/foo/bar')).toBe('foo/bar');
    expect(trimSlashes('foo/bar/')).toBe('foo/bar');
    expect(trimSlashes('/foo/bar/')).toBe('foo/bar');
  });

  it('ensureTrailingSlash', () => {
    expect(ensureTrailingSlash('')).toBe('/');
    expect(ensureTrailingSlash('/')).toBe('/');
  });

  it('ensures path prefix', () => {
    expect(ensurePathPrefix('https://index.docker.io', '/v2')).toBe(
      'https://index.docker.io/v2/',
    );
    expect(ensurePathPrefix('https://index.docker.io/v2', '/v2')).toBe(
      'https://index.docker.io/v2',
    );
    expect(
      ensurePathPrefix('https://index.docker.io/v2/something', '/v2'),
    ).toBe('https://index.docker.io/v2/something');
    expect(ensurePathPrefix('https://index.docker.io:443', '/v2')).toBe(
      'https://index.docker.io/v2/',
    );
    expect(
      ensurePathPrefix('https://index.docker.io/something?with=query', '/v2'),
    ).toBe('https://index.docker.io/v2/something?with=query');
  });

  it('joinUrlParts', () => {
    const registryUrl = 'https://some.test';
    expect(joinUrlParts(registryUrl, 'foo')).toBe(`${registryUrl}/foo`);
    expect(joinUrlParts(registryUrl, '/?foo')).toBe(`${registryUrl}/?foo`);
    expect(joinUrlParts(registryUrl, '/foo/bar/')).toBe(
      `${registryUrl}/foo/bar/`,
    );
    expect(joinUrlParts(`${registryUrl}/foo/`, '/foo/bar')).toBe(
      `${registryUrl}/foo/foo/bar`,
    );
    expect(joinUrlParts(`${registryUrl}/api/`, '/foo/bar')).toBe(
      `${registryUrl}/api/foo/bar`,
    );
    expect(joinUrlParts()).toBe('');
    expect(joinUrlParts('foo//////')).toBe('foo/');
    expect(joinUrlParts(`${registryUrl}/foo/`, '')).toBe(`${registryUrl}/foo`);
    expect(joinUrlParts(`${registryUrl}/foo`, '/')).toBe(`${registryUrl}/foo/`);
    expect(joinUrlParts(registryUrl, 'foo/', '//')).toBe(`${registryUrl}/foo/`);
  });

  it('createURLFromHostOrURL', () => {
    expect(createURLFromHostOrURL('https://some.test')).toEqual(
      parseUrl('https://some.test/')!,
    );
    expect(createURLFromHostOrURL('some.test')).toEqual(
      parseUrl('https://some.test/')!,
    );
  });

  it('parseLinkHeader', () => {
    expect(parseLinkHeader(null)).toBeNull();
    expect(parseLinkHeader(' '.repeat(2001))).toBeNull();
    expect(
      parseLinkHeader(
        '<https://api.github.com/user/9287/repos?page=3&per_page=100>; rel="next",' +
          '<https://api.github.com/user/9287/repos?page=1&per_page=100>; rel="prev"; pet="cat", ' +
          '<https://api.github.com/user/9287/repos?page=5&per_page=100>; rel="last"',
      ),
    ).toStrictEqual({
      next: {
        page: '3',
        per_page: '100',
        rel: 'next',
        url: 'https://api.github.com/user/9287/repos?page=3&per_page=100',
      },
      prev: {
        page: '1',
        per_page: '100',
        rel: 'prev',
        pet: 'cat',
        url: 'https://api.github.com/user/9287/repos?page=1&per_page=100',
      },
      last: {
        page: '5',
        per_page: '100',
        rel: 'last',
        url: 'https://api.github.com/user/9287/repos?page=5&per_page=100',
      },
    });
  });

  describe('parseLinkHeader parsing', () => {
    it('skips entries without rel or with an empty rel', () => {
      expect(parseLinkHeader('<https://x.test/a>; title="t"')).toEqual({});
      expect(parseLinkHeader('<https://x.test/a>; rel=""')).toEqual({});
      expect(parseLinkHeader('<https://x.test/a>')).toEqual({});
    });

    it('handles quoted and unquoted params', () => {
      expect(
        parseLinkHeader(
          '<https://x.test/a>; rel=next; title="a, b"; type=text/html',
        ),
      ).toEqual({
        next: {
          rel: 'next',
          title: 'a, b',
          type: 'text/html',
          url: 'https://x.test/a',
        },
      });
    });

    it('handles whitespace around separators and lowercases names', () => {
      expect(
        parseLinkHeader(
          '<https://x.test/a>  ;  REL = "next"  ,  <https://x.test/b>;rel=prev ',
        ),
      ).toEqual({
        next: { rel: 'next', url: 'https://x.test/a' },
        prev: { rel: 'prev', url: 'https://x.test/b' },
      });
    });

    it('ignores params without a name, value or equals sign', () => {
      expect(
        parseLinkHeader('<https://x.test/a>; rel=next; foo; =bar; baz='),
      ).toEqual({ next: { rel: 'next', url: 'https://x.test/a' } });
    });

    it('lets params override query parameters and uses the first query value', () => {
      expect(
        parseLinkHeader('<https://x.test/a?rel=prev&n=1&n=2>; rel="next"'),
      ).toEqual({
        next: { n: '1', rel: 'next', url: 'https://x.test/a?rel=prev&n=1&n=2' },
      });
    });

    it('supports relative URLs', () => {
      expect(
        parseLinkHeader('</v2/foo/tags/list?last=a%2Fb&n=100>; rel="next"'),
      ).toEqual({
        next: {
          last: 'a/b',
          n: '100',
          rel: 'next',
          url: '/v2/foo/tags/list?last=a%2Fb&n=100',
        },
      });
    });

    it('keeps entries whose URL cannot be parsed, without query params', () => {
      expect(parseLinkHeader('<http://[>; rel="next"')).toEqual({
        next: { rel: 'next', url: 'http://[' },
      });
    });

    it('returns an empty object for malformed entries', () => {
      expect(parseLinkHeader('garbage')).toEqual({});
      expect(parseLinkHeader('<https://x.test/a; rel="next"')).toEqual({});
    });

    it('ignores trailing commas after the last link', () => {
      expect(
        parseLinkHeader(
          '<https://x.test/a?n=1&last=2>; rel="next", <https://x.test/b>; rel=prev , ',
        ),
      ).toEqual({
        next: {
          n: '1',
          last: '2',
          rel: 'next',
          url: 'https://x.test/a?n=1&last=2',
        },
        prev: { rel: 'prev', url: 'https://x.test/b' },
      });
    });

    it('returns no links for separators only', () => {
      expect(parseLinkHeader(', ,')).toEqual({});
    });

    it('ignores long parameters without a value', () => {
      const spaces = ' '.repeat(1900 - 30);
      const header = `<https://x.test/a>; rel="next"; a${spaces}b`;

      const start = performance.now();
      const result = parseLinkHeader(header);
      const elapsed = performance.now() - start;

      expect(result).toEqual({
        next: { rel: 'next', url: 'https://x.test/a' },
      });
      expect(elapsed).toBeLessThan(100);
    });
  });

  it('massageHostUrl', () => {
    expect(massageHostUrl('domain.com')).toBe('domain.com');
    expect(massageHostUrl('domain.com:8080')).toBe('https://domain.com:8080');
    expect(massageHostUrl('domain.com/some/path')).toBe(
      'https://domain.com/some/path',
    );
    expect(massageHostUrl('https://domain.com')).toBe('https://domain.com');
  });

  describe('stripUrlCredentials', () => {
    it('removes username and password', () => {
      expect(stripUrlCredentials('https://user:pass@example.com/simple/')).toBe(
        'https://example.com/simple/',
      );
    });

    it('removes a placeholder-style userinfo', () => {
      expect(
        stripUrlCredentials('https://${USER}:${PASS}@example.com/simple/'),
      ).toBe('https://example.com/simple/');
    });

    it('returns the href unchanged when there is no userinfo', () => {
      expect(stripUrlCredentials('https://example.com/simple/')).toBe(
        'https://example.com/simple/',
      );
    });

    it('returns null for an unparseable URL', () => {
      expect(stripUrlCredentials('not-a-url')).toBeNull();
    });

    it('accepts a URL instance without mutating it', () => {
      const url = parseUrl('https://user:pass@example.com/simple/')!;
      expect(stripUrlCredentials(url)).toBe('https://example.com/simple/');
      expect(url.username).toBe('user');
      expect(url.password).toBe('pass');
    });
  });

  describe('hasUrlCredentials', () => {
    it.each`
      text                                                           | expected
      ${'https://user:token@example.com/simple/'}                    | ${true}
      ${'registry = "HTTPS://user:token@example.com"'}               | ${true}
      ${'git+https://ghp_0123456789abcdef@github.com/org/repo.git'}  | ${true}
      ${'git+https://ghp_token@github.com/org/repo.git#v1.0.0'}      | ${false}
      ${'https://jdoe@bitbucket.org/acme/lib.git'}                   | ${false}
      ${'git+https://git@gitlab.com/grp/repo.git'}                   | ${false}
      ${'https://abcdefghijklmnop@example.com/'}                     | ${true}
      ${'https://abcdefghijklmno@example.com/'}                      | ${false}
      ${'https://jdoe:x@bitbucket.org/acme/lib.git'}                 | ${true}
      ${'https://x-access-token:secret@github.com/org/repo'}         | ${true}
      ${'git::https://user:p%40ss@example.com/mod.git?ref=v1'}       | ${true}
      ${'ssh://git:secret@example.com/org/repo.git'}                 | ${true}
      ${'https://example.com/ https://user:token@example.com/'}      | ${true}
      ${'https://example.com/simple/'}                               | ${false}
      ${'https://registry.example.com/@scope/pkg'}                   | ${false}
      ${'https://${USER}:${TOKEN}@example.com/simple/'}              | ${false}
      ${'https://user:${TOKEN}@example.com/simple/'}                 | ${false}
      ${'https://{{ username }}:{{ password }}@example.com/simple/'} | ${false}
      ${'https://$%7BUSER%7D:$%7BTOKEN%7D@example.com/simple/'}      | ${false}
      ${'https://{{token}}@example.com/simple/'}                     | ${false}
      ${'https://${TOKEN}@example.com/simple/'}                      | ${false}
      ${'https://$USER:$PASS@example.com/simple/'}                   | ${false}
      ${'https://user:$PASS@example.com/simple/'}                    | ${false}
      ${'https://user:$Pass@example.com/simple/'}                    | ${true}
      ${'https://$TOKEN@example.com/simple/'}                        | ${false}
      ${'https://$TOKEN_0123456789AB@example.com/simple/'}           | ${false}
      ${'https://$token_0123456789ab@example.com/simple/'}           | ${true}
      ${'https://user:$ecret@example.com/simple/'}                   | ${true}
      ${'https://user:pre${X}@example.com/simple/'}                  | ${true}
      ${'https://user:${PASS@example.com/simple/'}                   | ${true}
      ${'https://user:${PASS}x@example.com/simple/'}                 | ${true}
      ${'https://user:${PRE}${PASS}@example.com/simple/'}            | ${true}
      ${'https://${USER}${SUFFIX}:${PASS}@example.com/simple/'}      | ${false}
      ${'https://user:pa:ss@example.com/simple/'}                    | ${true}
      ${'https://user:${PASS}:x@example.com/simple/'}                | ${true}
      ${'https://{{token}}x@example.com/simple/'}                    | ${false}
      ${'https://{{token}}0123456789@example.com/simple/'}           | ${true}
      ${'https://us%20er:pa%20ss@example.com/simple/'}               | ${true}
      ${'https://us er:pa ss@example.com/simple/'}                   | ${false}
      ${'https://user:p4$$word@example.com/simple/'}                 | ${true}
      ${'https://$@example.com/simple/'}                             | ${false}
      ${'https://%E0%A4%A@example.com/'}                             | ${false}
      ${'https://%E0%A4%Azzzzzzzzz@example.com/'}                    | ${true}
      ${'https://token:@example.com/'}                               | ${false}
      ${'https://abcdefghijklmnop:@example.com/'}                    | ${true}
      ${'https://:@example.com/'}                                    | ${false}
      ${'https://oauth2accesstoken@region-python.pkg.dev/p/simple/'} | ${false}
      ${'https://oauth2accesstoken:@region-docker.pkg.dev/p/'}       | ${false}
      ${'https://oauth2accesstoken:secret@region-docker.pkg.dev/p/'} | ${true}
      ${'https://myorg@dev.azure.com/myorg/proj/_git/mod'}           | ${false}
      ${'https://MyOrg@dev.azure.com/myorg/proj/_git/mod'}           | ${false}
      ${'git+https://user@bitbucket.org/user/repo.git'}              | ${false}
      ${'git::https://user@bitbucket.org/user/repo.git?ref=v1'}      | ${false}
      ${'https://ghp_0123456789abcdef@github.com/org/repo'}          | ${true}
      ${'https://myorg:secret@dev.azure.com/myorg/proj/_git/mod'}    | ${true}
      ${'https://token@example.com'}                                 | ${false}
      ${'https://abcdefghijklmnop@example.com'}                      | ${true}
      ${'https://abcdefghijklmnop@dev.azure.com/abcdefghijklmnop/p'} | ${false}
      ${'ssh://git:@github.com/org/repo.git'}                        | ${false}
      ${'ssh://git@github.com/org/repo.git'}                         | ${false}
      ${'git+ssh://git@github.com/org/repo.git'}                     | ${false}
      ${'docker://alpine:3.18@sha256:abcdef'}                        | ${false}
      ${'git@github.com:org/repo.git'}                               | ${false}
      ${'user@example.com'}                                          | ${false}
    `('returns $expected for $text', ({ text, expected }) => {
      expect(hasUrlCredentials(text)).toBe(expected);
    });
  });

  describe('isUserinfoPlaceholder', () => {
    it.each`
      value                                         | expected
      ${'${USER}'}                                  | ${true}
      ${'$%7BUSER%7D'}                              | ${true}
      ${'{{ user }}'}                               | ${true}
      ${'{{user}}'}                                 | ${true}
      ${'%7B%7B%20user%20%7D%7D'}                   | ${true}
      ${'${{ secrets.TOKEN }}'}                     | ${true}
      ${'${{secrets.TOKEN}}'}                       | ${true}
      ${'%24%7B%7B%20secrets.TOKEN%20%7D%7D'}       | ${true}
      ${'${env.TOKEN}'}                             | ${true}
      ${'%24%7Benv.TOKEN%7D'}                       | ${true}
      ${'${TOKEN:?missing token}'}                  | ${true}
      ${'%24%7BTOKEN%3A%3Fmissing%20token%7D'}      | ${true}
      ${'${TOKEN?missing}'}                         | ${true}
      ${'%24%7BTOKEN%3Fmissing%7D'}                 | ${true}
      ${'$USER'}                                    | ${true}
      ${'$NPM_TOKEN_2'}                             | ${true}
      ${'%24USER'}                                  | ${true}
      ${'${USER'}                                   | ${false}
      ${'${USER}x'}                                 | ${false}
      ${'${NAME}extra'}                             | ${false}
      ${'pre${USER}'}                               | ${false}
      ${'${USER}${PASS}'}                           | ${false}
      ${'${}'}                                      | ${false}
      ${'${1USER}'}                                 | ${false}
      ${'{{user}}x'}                                | ${false}
      ${'{{ user.name }}'}                          | ${false}
      ${'${{ }}'}                                   | ${false}
      ${'${{ secrets.TOKEN }}x'}                    | ${false}
      ${'${{ secrets.TOKEN }}${{ secrets.OTHER }}'} | ${false}
      ${'%24%7B%7B%20secrets.TOKEN%20%7D%7Dx'}      | ${false}
      ${'${env.}'}                                  | ${false}
      ${'${env.TOKEN}x'}                            | ${false}
      ${'%24%7Benv.1TOKEN%7D'}                      | ${false}
      ${'${TOKEN:-default}'}                        | ${false}
      ${'${TOKEN-default}'}                         | ${false}
      ${'${TOKEN:=default}'}                        | ${false}
      ${'%24%7BTOKEN%3A-default%7D'}                | ${false}
      ${'${TOKEN:?missing}x'}                       | ${false}
      ${'%24%7BTOKEN%3F%7Bmissing%7D%7D'}           | ${false}
      ${'$USER$PASS'}                               | ${false}
      ${'$USERx$'}                                  | ${false}
      ${'$user'}                                    | ${false}
      ${'$User'}                                    | ${false}
      ${'$ecret'}                                   | ${false}
      ${'%24ecret'}                                 | ${false}
      ${'$1ABC'}                                    | ${false}
      ${'$1abc'}                                    | ${false}
      ${'%241ABC'}                                  | ${false}
      ${'user'}                                     | ${false}
      ${'p4$$word'}                                 | ${false}
      ${'pa$$word'}                                 | ${false}
      ${'$'}                                        | ${false}
      ${'%24'}                                      | ${false}
      ${''}                                         | ${false}
    `('returns $expected for $value', ({ value, expected }) => {
      expect(isUserinfoPlaceholder(value)).toBe(expected);
    });
  });

  describe('containsUrlCredentials', () => {
    it.each`
      value                                                                     | expected
      ${'https://user:token@example.com/'}                                      | ${true}
      ${['https://example.com/', 'https://user:token@example.com/']}            | ${true}
      ${{ deps: [{ managerData: { url: 'https://user:token@example.com' } }] }} | ${true}
      ${{ deps: [{ registryUrls: ['https://example.com/'], lineNumber: 1 }] }}  | ${false}
      ${{ deps: [{ depName: 'https://myorg@dev.azure.com/myorg/p/_git/m' }] }}  | ${false}
      ${null}                                                                   | ${false}
      ${42}                                                                     | ${false}
    `('returns $expected for $value', ({ value, expected }) => {
      expect(containsUrlCredentials(value)).toBe(expected);
    });
  });

  describe('withoutUrlCredentials', () => {
    it.each`
      text                                                                     | expected
      ${'getReleases:https://user:pass@host/x'}                                | ${'getReleases:https://host/x'}
      ${'git+https://token@git.example.com/org/repo.git#v1'}                   | ${'git+https://token@git.example.com/org/repo.git#v1'}
      ${'git+https://glpat-0123456789abcdef@git.example.com/org/repo.git#v1'}  | ${'git+https://git.example.com/org/repo.git#v1'}
      ${'git+ssh://git@github.com/org/repo'}                                   | ${'git+ssh://git@github.com/org/repo'}
      ${'https://oauth2accesstoken@host/'}                                     | ${'https://oauth2accesstoken@host/'}
      ${'https://myorg@dev.azure.com/myorg/proj/_git/mod'}                     | ${'https://myorg@dev.azure.com/myorg/proj/_git/mod'}
      ${'git+https://ghp_0123456789abcdef@github.com/org/repo'}                | ${'git+https://github.com/org/repo'}
      ${'https://myorg:secret@dev.azure.com/myorg/proj/_git/mod'}              | ${'https://dev.azure.com/myorg/proj/_git/mod'}
      ${'x https://a@h/b https://user@h/user/r https://tok@h/org'}             | ${'x https://a@h/b https://user@h/user/r https://tok@h/org'}
      ${'x https://abcdefghijklmnop@h/b https://abcdefghijklmnopq@h/org'}      | ${'x https://h/b https://h/org'}
      ${'https://${USER}:${PASS}@host/'}                                       | ${'https://${USER}:${PASS}@host/'}
      ${'https://{{user}}:{{pass}}@host/'}                                     | ${'https://{{user}}:{{pass}}@host/'}
      ${'https://$USER:$PASS@host/'}                                           | ${'https://$USER:$PASS@host/'}
      ${'https://user:$ecret@host/'}                                           | ${'https://host/'}
      ${'https://user:${{secrets.TOKEN}}@host/'}                               | ${'https://user:${{secrets.TOKEN}}@host/'}
      ${'https://user:${env.TOKEN}@host/'}                                     | ${'https://user:${env.TOKEN}@host/'}
      ${'https://user:%24%7BTOKEN%3A%3Funset%7D@host/'}                        | ${'https://user:%24%7BTOKEN%3A%3Funset%7D@host/'}
      ${'https://user:${TOKEN:-secret}@host/'}                                 | ${'https://host/'}
      ${'https://user:pre${PASS}@host/'}                                       | ${'https://host/'}
      ${'https://user:${PRE}${PASS}@host/'}                                    | ${'https://host/'}
      ${'https://us%20er:pa%20ss@host/'}                                       | ${'https://host/'}
      ${'https://us er:pa ss@host/'}                                           | ${'https://us er:pa ss@host/'}
      ${'no url in here at all'}                                               | ${'no url in here at all'}
      ${'https://user:pass@a.example.com/ https://user2:pass2@b.example.com/'} | ${'https://a.example.com/ https://b.example.com/'}
    `('returns $expected for $text', ({ text, expected }) => {
      expect(withoutUrlCredentials(text)).toBe(expected);
    });
  });

  describe('resolveSameOriginUrl', () => {
    it('resolves a same-origin absolute URL', () => {
      expect(
        resolveSameOriginUrl(
          'https://registry.example.com/v2/foo/tags/list?n=10',
          'https://registry.example.com/v2/foo/tags/list?n=10&last=z',
        ),
      ).toBe('https://registry.example.com/v2/foo/tags/list?n=10&last=z');
    });

    it('upgrades an HTTP URL to HTTPS when the host is the same', () => {
      expect(
        resolveSameOriginUrl(
          'https://community.chocolatey.org/api/v2/FindPackagesById',
          'http://community.chocolatey.org/api/v2/FindPackagesById?page=2',
        ),
      ).toBe('https://community.chocolatey.org/api/v2/FindPackagesById?page=2');
    });

    it('does not upgrade HTTP to HTTPS when the next URL has a non-standard port', () => {
      expect(
        resolveSameOriginUrl(
          'https://community.chocolatey.org/api/v2/FindPackagesById',
          'http://community.chocolatey.org:8080/api/v2/FindPackagesById?page=2',
        ),
      ).toBeNull();
    });

    it('rejects a different port on the same host', () => {
      expect(
        resolveSameOriginUrl(
          'https://registry.example.com:8443/v2/foo',
          'https://registry.example.com/v2/foo?page=2',
        ),
      ).toBeNull();
    });

    it('resolves a relative next URL against the base', () => {
      expect(
        resolveSameOriginUrl(
          'https://registry.example.com/v2/foo/tags/list?n=10',
          '/v2/foo/tags/list?n=10&last=z',
        ),
      ).toBe('https://registry.example.com/v2/foo/tags/list?n=10&last=z');
    });

    it('rejects a cross-origin next URL', () => {
      expect(
        resolveSameOriginUrl(
          'https://registry.example.com/v2/foo/tags/list?n=10',
          'https://attacker.example.com/v2/steal/tags/list',
        ),
      ).toBeNull();
    });

    it('rejects when the base URL is invalid', () => {
      expect(
        resolveSameOriginUrl('not a url', 'https://registry.example.com/next'),
      ).toBeNull();
    });

    it('rejects when the next URL is invalid', () => {
      expect(
        resolveSameOriginUrl('https://registry.example.com/v2/', 'http://'),
      ).toBeNull();
    });

    it('accepts a URL instance as the base', () => {
      expect(
        resolveSameOriginUrl(
          parseUrl('https://registry.example.com/v2/foo?n=10')!,
          'https://registry.example.com/v2/foo?n=10&page=2',
        ),
      ).toBe('https://registry.example.com/v2/foo?n=10&page=2');
    });
  });
});
