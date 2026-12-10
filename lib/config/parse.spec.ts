import { codeBlock } from 'common-tags';
import { parseFileConfig } from './parse.ts';

describe('config/parse', () => {
  describe('json', () => {
    it('parses', () => {
      expect(parseFileConfig('config.json', '{}')).toEqual({
        success: true,
        parsedContents: {},
      });
    });

    it('parses jsonc with trailing comma', () => {
      const content = codeBlock`
        // comment
        {
          "extends": ["config:best-practices"],
        }
      `;
      expect(parseFileConfig('config.jsonc', content)).toEqual({
        success: true,
        parsedContents: { extends: ['config:best-practices'] },
      });
    });

    it('keeps commas inside strings', () => {
      const content = codeBlock`
        {
          "foo": "a,]",
          "bar": "b,}",
        }
      `;
      expect(parseFileConfig('config.jsonc', content)).toEqual({
        success: true,
        parsedContents: { foo: 'a,]', bar: 'b,}' },
      });
    });

    it('parses json with comments and trailing commas', () => {
      const content = codeBlock`
        /* block */
        {
          // line
          "a": [1, 2,],
          "b": { "c": true, },
        }
      `;
      expect(parseFileConfig('config.json', content)).toEqual({
        success: true,
        parsedContents: { a: [1, 2], b: { c: true } },
      });
    });

    it.each`
      content
      ${'{'}
      ${'{"a":'}
      ${'{"a":1'}
      ${'{"a" 1}'}
      ${'[1, 2'}
      ${'cannot parse'}
      ${''}
    `('returns error for malformed json $content', ({ content }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: expect.any(String),
      });
    });

    it.each`
      content
      ${'{a:1}'}
      ${"{'a':1}"}
      ${'{"a": 0x10}'}
    `('rejects json5-only syntax $content', ({ content }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: expect.any(String),
      });
    });

    it.each`
      name                | content                               | key
      ${'top level'}      | ${'{"foo": 1, "foo": 2}'}             | ${'foo'}
      ${'nested'}         | ${'{"a": {"bar": 1, "bar": 2}}'}      | ${'bar'}
      ${'inside arrays'}  | ${'{"a": [{"baz": 1, "baz": 2}]}'}    | ${'baz'}
      ${'unicode escape'} | ${`{"qux": 1, "${'\\u'}0071ux": 2}`}  | ${'qux'}
      ${'with comments'}  | ${'{\n// c\n"foo": 1,\n"foo": 2,\n}'} | ${'foo'}
    `('returns error for duplicate keys $name', ({ content, key }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Duplicate keys in JSON',
        validationMessage: expect.stringContaining(key),
      });
    });

    it('allows the same key in sibling objects', () => {
      expect(
        parseFileConfig('config.json', '{"a": {"x": 1}, "b": {"x": 2}}'),
      ).toEqual({
        success: true,
        parsedContents: { a: { x: 1 }, b: { x: 2 } },
      });
    });
  });

  describe('json5', () => {
    it('parses', () => {
      expect(parseFileConfig('config.json5', '{}')).toEqual({
        success: true,
        parsedContents: {},
      });
    });

    it('returns error', () => {
      expect(parseFileConfig('config.json5', '{')).toEqual({
        success: false,
        validationError: 'Invalid JSON5 (parsing failed)',
        validationMessage:
          'JSON5.parse error: `JSON5: invalid end of input at 1:2`',
      });
    });
  });
});
