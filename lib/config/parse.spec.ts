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
      name                     | content                | message
      ${'unclosed object'}     | ${'{'}                 | ${"Expected property name or '}' in JSON at position 1 (line 1 column 2)"}
      ${'missing value'}       | ${'{"a":'}             | ${'Unexpected end of JSON input'}
      ${'unclosed value'}      | ${'{"a":1'}            | ${"Expected ',' or '}' after property value in JSON at position 6 (line 1 column 7)"}
      ${'missing colon'}       | ${'{"a" 1}'}           | ${"Expected ':' after property name in JSON at position 5 (line 1 column 6)"}
      ${'unclosed array'}      | ${'[1, 2'}             | ${"Expected ',' or ']' after array element in JSON at position 5 (line 1 column 6)"}
      ${'extra closing brace'} | ${'{"a": 1}}'}         | ${'Unexpected non-whitespace character after JSON at position 8 (line 1 column 9)'}
      ${'plain text'}          | ${'cannot parse'}      | ${`Unexpected token 'c', "cannot parse" is not valid JSON`}
      ${'empty content'}       | ${''}                  | ${'Unexpected end of JSON input'}
      ${'only a comment'}      | ${'// only a comment'} | ${'Unexpected end of JSON input'}
      ${'trailing comma'}      | ${'{"a": [1, 2,'}      | ${'Unexpected end of JSON input'}
    `('returns error for malformed json: $name', ({ content, message }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: message,
      });
    });

    it.each`
      name               | content          | message
      ${'unquoted key'}  | ${'{a:1}'}       | ${"Expected property name or '}' in JSON at position 1 (line 1 column 2)"}
      ${'single quotes'} | ${"{'a':1}"}     | ${"Expected property name or '}' in JSON at position 1 (line 1 column 2)"}
      ${'hexadecimal'}   | ${'{"a": 0x10}'} | ${"Expected ',' or '}' after property value in JSON at position 7 (line 1 column 8)"}
    `('rejects json5-only syntax: $name', ({ content, message }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: message,
      });
    });

    it.each`
      name                       | content                                      | key
      ${'top level'}             | ${'{"foo": 1, "foo": 2}'}                    | ${'foo'}
      ${'three times'}           | ${'{"foo": 1, "foo": 2, "foo": 3}'}          | ${'foo'}
      ${'nested'}                | ${'{"a": {"bar": 1, "bar": 2}}'}             | ${'bar'}
      ${'inside arrays'}         | ${'{"a": [{"baz": 1, "baz": 2}]}'}           | ${'baz'}
      ${'with comments'}         | ${'{\n// c\n"foo": 1,\n"foo": 2,\n}'}        | ${'foo'}
      ${'with spaces'}           | ${'{"a b": 1, "a b": 2}'}                    | ${'a b'}
      ${'with escaped quote'}    | ${'{"a\\"b": 1, "a\\"b": 2}'}                | ${'a"b'}
      ${'with delimiter in key'} | ${'{"a\\" near b": 1, "a\\" near b": 2}'}    | ${'a" near b'}
      ${'with unicode in key'}   | ${'{"😀": 1, "😀": 2}'}                      | ${'😀'}
      ${'unicode escape second'} | ${'{"qux": 1, "\\u0071ux": 2}'}              | ${'qux'}
      ${'unicode escape first'}  | ${'{"\\u0071ux": 1, "qux": 2}'}              | ${'qux'}
      ${'unicode escape both'}   | ${'{"\\u0071ux": 1, "\\u0071ux": 2}'}        | ${'qux'}
      ${'surrogate pair escape'} | ${'{"\\ud83d\\ude00": 1, "😀": 2}'}          | ${'😀'}
      ${'special property name'} | ${'{"__proto__": 1, "__proto__": 2}'}        | ${'__proto__'}
      ${'first in document'}     | ${'{"a": 1, "a": 2, "b": 1, "b": 2}'}        | ${'a'}
      ${'nested before parent'}  | ${'{"a": {"x": 1, "x": 2}, "a": 3}'}         | ${'x'}
      ${'nested in duplicate'}   | ${'{"a": 1, "a": {"x": 1, "x": 2}}'}         | ${'x'}
      ${'nested then later key'} | ${'{"x": {"y": 1, "y": 2}, "x": 3}'}         | ${'y'}
      ${'outer before nested'}   | ${'{"a": 1, "a": 2, "b": {"c": 1, "c": 2}}'} | ${'a'}
      ${'array of arrays'}       | ${'[[{"k": 1}], [{"m": 1, "m": 2}]]'}        | ${'m'}
    `('returns error for duplicate keys: $name', ({ content, key }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Duplicate keys in JSON',
        validationMessage: `Duplicate key: ${key}`,
      });
    });

    it.each`
      name                         | content                                                       | key
      ${'lone low surrogate'}      | ${'{"\\ude00": 1, "\\ude00": 2}'}                             | ${String.fromCharCode(0xde00)}
      ${'lone high surrogate'}     | ${'{"\\ud83d": 1, "\\ud83d": 2}'}                             | ${String.fromCharCode(0xd83d)}
      ${'two high surrogates'}     | ${'{"\\ud83d\\ud83d": 1, "\\ud83d\\ud83d": 2}'}               | ${String.fromCharCode(0xd83d, 0xd83d)}
      ${'uppercase hex digits'}    | ${'{"\\uDE00": 1, "\\ude00": 2}'}                             | ${String.fromCharCode(0xde00)}
      ${'pair next to lone'}       | ${'{"\\ud83d\\ude00": 1, "\\ud83d\\ude00": 2, "\\ude00": 3}'} | ${'😀'}
      ${'escaped backslash'}       | ${'{"\\\\ud800": 1, "\\\\ud800": 2, "\\ude00": 3}'}           | ${'\\ud800'}
      ${'lone surrogate before'}   | ${'{"\\ude00": 1, "a": 1, "a": 2}'}                           | ${'a'}
      ${'lone surrogate in value'} | ${'{"a": "\\ude00", "b": 1, "b": 2}'}                         | ${'b'}
    `(
      'returns error for duplicate keys with lone surrogates: $name',
      ({ content, key }) => {
        expect(parseFileConfig('config.json', content)).toEqual({
          success: false,
          validationError: 'Duplicate keys in JSON',
          validationMessage: `Duplicate key: ${key}`,
        });
      },
    );

    it('allows a lone surrogate in json', () => {
      expect(parseFileConfig('config.json', '{"a": "\\ude00"}')).toEqual({
        success: true,
        parsedContents: { a: String.fromCharCode(0xde00) },
      });
    });

    it('returns error for a lone surrogate in jsonc', () => {
      expect(parseFileConfig('config.jsonc', '{"a": "\\ude00"}')).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage:
          "JSON.parse error:  `Parse error: Invalid unicode escape sequence. 'de00 (unpaired low surrogate)' is not a valid UTF8 character on line 1 column 8`",
      });
    });

    it.each`
      name                  | content
      ${'top level'}        | ${'{"": 1}'}
      ${'nested'}           | ${'{"a": {"": 1}}'}
      ${'inside arrays'}    | ${'[{"": 1}]'}
      ${'after other keys'} | ${'{"a": 1, "": 3}'}
      ${'before duplicate'} | ${'{"": 1, "a": 1, "a": 2}'}
    `('returns error for empty keys: $name', ({ content }) => {
      expect(parseFileConfig('config.json', content)).toEqual({
        success: false,
        validationError: 'Invalid JSON (parsing failed)',
        validationMessage: 'Empty object keys are not supported',
      });
    });

    it('allows duplicate values in arrays', () => {
      expect(
        parseFileConfig('config.json', '{"a": [1, 1, {"x": 1}, {"x": 1}]}'),
      ).toEqual({
        success: true,
        parsedContents: { a: [1, 1, { x: 1 }, { x: 1 }] },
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
