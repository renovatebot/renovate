import { rubyMarshal } from '~test/ruby-marshal.ts';
import { parseMarshal } from './marshal.ts';

function hexBody(...parts: string[]): Buffer {
  return Buffer.from(parts.join('').replaceAll(/\s/g, ''), 'hex');
}

describe('modules/datasource/rubygems/marshal', () => {
  describe('parseMarshal', () => {
    it('decodes the output of Marshal.dump', () => {
      const data = [
        {
          name: 'foobar',
          number: '1.0.0',
          platform: 'ruby',
          dependencies: [
            ['baz', '>= 1.0'],
            ['qux', '~> 2.0, < 3'],
          ],
        },
        { name: 'foobar', number: '1.0.1', platform: null, dependencies: [] },
        { name: 'foobar', number: '2.0.0.rc1', ok: true, no: false, n: -300 },
        {
          name: 'foobär-日本',
          number: '1.0.0-é日本🙂',
          dependencies: [['bäz-🙂', '>= 1.0']],
        },
      ];

      expect(parseMarshal(rubyMarshal(data))).toEqual(data);
    });

    it.each`
      name                   | body                                                                   | expected
      ${'a US-ASCII string'} | ${'04085b067b063a0b6e756d62657249220a312e302e30063a064546'}            | ${[{ number: '1.0.0' }]}
      ${'a binary string'}   | ${'04085b067b063a0b6e756d626572220a312e302e30'}                        | ${[{ number: '1.0.0' }]}
      ${'a repeated symbol'} | ${'04085b077b063a0b6e756d62657222 0a312e302e307b063b00220a322e302e30'} | ${[{ number: '1.0.0' }, { number: '2.0.0' }]}
    `('decodes $name', ({ body, expected }) => {
      expect(parseMarshal(hexBody(body))).toEqual(expected);
    });

    it.each`
      name                              | value                                                                                                                                             | expected
      ${'nil'}                          | ${'30'}                                                                                                                                           | ${null}
      ${'true'}                         | ${'54'}                                                                                                                                           | ${true}
      ${'false'}                        | ${'46'}                                                                                                                                           | ${false}
      ${'a float'}                      | ${'66 08 312e35'}                                                                                                                                 | ${1.5}
      ${'a positive bignum'}            | ${'6c 2b 08 010203040506'}                                                                                                                        | ${6618611909121}
      ${'a negative bignum'}            | ${'6c 2d 06 0102'}                                                                                                                                | ${-513}
      ${'a regexp'}                     | ${'2f 08 616263 00'}                                                                                                                              | ${{}}
      ${'a class'}                      | ${'63 08 466f6f'}                                                                                                                                 | ${{}}
      ${'a module'}                     | ${'6d 08 466f6f'}                                                                                                                                 | ${{}}
      ${'an old class or module'}       | ${'4d 08 466f6f'}                                                                                                                                 | ${{}}
      ${'a _dump object'}               | ${'75 3a0661 08 616263'}                                                                                                                          | ${{}}
      ${'a marshal_dump object'}        | ${'55 3a0661 22 06 61'}                                                                                                                           | ${{}}
      ${'an object'}                    | ${'6f 3a0661 07 3b00 22 06 61 3b00 30'}                                                                                                           | ${{}}
      ${'a struct'}                     | ${'53 3a0661 08 3b00 30 6906 30 30 30'}                                                                                                           | ${{ a: null, 1: null }}
      ${'a string subclass'}            | ${'43 3a0661 22 06 62'}                                                                                                                           | ${'b'}
      ${'a hash with a default'}        | ${'7d 06 3a0661 30 30'}                                                                                                                           | ${{ a: null }}
      ${'a hash with a string default'} | ${'7d 06 3a0661 30 22 06 62'}                                                                                                                     | ${{ a: null }}
      ${'a string with ivars'}          | ${'49 22 06 61 06 3a0645 54'}                                                                                                                     | ${'a'}
      ${'nested arrays and hashes'}     | ${'5b 07 5b 00 7b 00'}                                                                                                                            | ${[[], {}]}
      ${'an object link'}               | ${'5b 07 22 06 61 40 06'}                                                                                                                         | ${['a', 'a']}
      ${'all fixnum encodings'}         | ${'5b 18 30 54 46 6900 6906 697f 69017b 6901ff 69020001 6902ffff 6903000001 690400000001 69fa 6980 69fb 69ff84 69fefffe 69fd0000ff 69fcfffffffe'} | ${[null, true, false, 0, 1, 122, 123, 255, 256, 65535, 65536, 16777216, -1, -123, 0, -124, -257, -65536, -16777217]}
    `('decodes $name', ({ value, expected }) => {
      expect(parseMarshal(hexBody('0408', value))).toEqual(expected);
    });

    it('decodes multi-byte fixnum lengths', () => {
      const body = hexBody(
        '0408 5b0a',
        '22 0a 312e302e30',
        '22 01 05 312e302e31',
        '22 02 0500 312e302e32',
        '22 03 050000 312e302e33',
        '22 04 05000000 312e302e34',
      );

      expect(parseMarshal(body)).toEqual([
        '1.0.0',
        '1.0.1',
        '1.0.2',
        '1.0.3',
        '1.0.4',
      ]);
    });

    it('uses string and number keys and ignores keys of other types', () => {
      const body = hexBody(
        '0408 7b08 30 30 6906 30',
        '22 0b 6e756d626572 220a312e302e30',
      );

      expect(parseMarshal(body)).toEqual({ 1: null, number: '1.0.0' });
    });

    it('decodes keys named like Object properties as own properties', () => {
      const body = hexBody('0408 7b06 3a0e5f5f70726f746f5f5f 30');

      const res = parseMarshal(body);

      expect(Object.keys(res as object)).toEqual(['__proto__']);
      expect(Object.getPrototypeOf(res)).toBe(Object.prototype);
    });

    it('ignores trailing data and accepts older minor versions', () => {
      expect(parseMarshal(hexBody('0407 5b06 30 ffff'))).toEqual([null]);
    });

    it.each`
      name                                | body                                 | error
      ${'an empty body'}                  | ${''}                                | ${'Marshal data too short'}
      ${'a truncated body'}               | ${'0408 5b06 7b06 3a0b6e756d626572'} | ${'Marshal data too short'}
      ${'a non-Marshal body'}             | ${'3c68746d6c3e'}                    | ${'Unsupported Marshal format version 60.104'}
      ${'a wrong major version'}          | ${'0509 5b00'}                       | ${'Unsupported Marshal format version 5.9'}
      ${'an unsupported minor version'}   | ${'0409 5b00'}                       | ${'Unsupported Marshal format version 4.9'}
      ${'an unknown type'}                | ${'0408 5b06 3f'}                    | ${'Unsupported Marshal type 0x3f'}
      ${'an extended object'}             | ${'0408 65'}                         | ${'Unsupported Marshal type 0x65'}
      ${'a TYPE_DATA object'}             | ${'0408 64'}                         | ${'Unsupported Marshal type 0x64'}
      ${'a negative string length'}       | ${'0408 5b06 22 fa'}                 | ${'Invalid Marshal length'}
      ${'a negative multi-byte length'}   | ${'0408 22 ff84'}                    | ${'Invalid Marshal length'}
      ${'a string beyond the input'}      | ${'0408 5b06 22 7f 31'}              | ${'Invalid Marshal length'}
      ${'an array beyond the input'}      | ${'0408 5b 7f 30'}                   | ${'Invalid Marshal length'}
      ${'a hash beyond the input'}        | ${'0408 5b06 7b 0a 30 30'}           | ${'Invalid Marshal length'}
      ${'a bignum beyond the input'}      | ${'0408 5b06 6c 2b 0a 0102'}         | ${'Invalid Marshal length'}
      ${'an unknown symbol link'}         | ${'0408 5b06 3b 00'}                 | ${'Invalid Marshal link'}
      ${'a negative symbol link'}         | ${'0408 5b06 3b fa'}                 | ${'Invalid Marshal link'}
      ${'an unknown object link'}         | ${'0408 5b06 40 06'}                 | ${'Invalid Marshal link'}
      ${'nesting beyond the depth limit'} | ${`0408 ${'5b06'.repeat(70)} 5b00`}  | ${'Marshal data nested too deeply'}
    `('throws for $name', ({ body, error }) => {
      expect(() => parseMarshal(hexBody(body))).toThrow(new Error(error));
    });
  });
});
