import { isNumber, isString } from '@sindresorhus/is';

const MAX_DEPTH = 64;

const decoder = new TextDecoder();

class MarshalReader {
  private pos = 0;
  private readonly symbols: string[] = [];
  private readonly objects: unknown[] = [];

  private readonly buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  read(): unknown {
    const major = this.byte();
    const minor = this.byte();
    if (major !== 4 || minor > 8) {
      throw new Error(`Unsupported Marshal format version ${major}.${minor}`);
    }
    return this.value(0);
  }

  private byte(): number {
    const byte = this.buf[this.pos++];
    if (byte === undefined) {
      throw new Error('Marshal data too short');
    }
    return byte;
  }

  private int(): number {
    const raw = this.byte();
    const tag = raw > 127 ? raw - 256 : raw;
    if (tag === 0) {
      return 0;
    }
    if (tag > 4) {
      return tag - 5;
    }
    if (tag < -4) {
      return tag + 5;
    }
    const size = Math.abs(tag);
    let sum = 0;
    for (let i = 0; i < size; i++) {
      sum += this.byte() * 256 ** i;
    }
    return tag < 0 ? sum - 256 ** size : sum;
  }

  /**
   * Reads an element count and checks that the remaining input can hold that
   * many elements of at least `unit` bytes.
   */
  private length(unit: number): number {
    const length = this.int();
    if (length < 0 || length * unit > this.buf.length - this.pos) {
      throw new Error('Invalid Marshal length');
    }
    return length;
  }

  private bytes(): Uint8Array {
    const length = this.length(1);
    this.pos += length;
    return this.buf.subarray(this.pos - length, this.pos);
  }

  private text(): string {
    return decoder.decode(this.bytes());
  }

  private register<T>(value: T): T {
    this.objects.push(value);
    return value;
  }

  private link<T>(table: T[], index: number): T {
    if (index < 0 || index >= table.length) {
      throw new Error('Invalid Marshal link');
    }
    return table[index];
  }

  private pairs(count: number, depth: number, target?: object): void {
    for (let i = 0; i < count; i++) {
      const key = this.value(depth + 1);
      const value = this.value(depth + 1);
      const isPropertyKey = isString(key) || isNumber(key);
      if (target && isPropertyKey) {
        Object.defineProperty(target, key, {
          value,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      }
    }
  }

  private value(depth: number): unknown {
    if (depth > MAX_DEPTH) {
      throw new Error('Marshal data nested too deeply');
    }
    const type = this.byte();
    switch (type) {
      case 0x30: // '0' nil
        return null;
      case 0x54: // 'T' true
        return true;
      case 0x46: // 'F' false
        return false;
      case 0x69: // 'i' fixnum
        return this.int();
      case 0x22: // '"' string
        return this.register(this.text());
      case 0x3a: {
        // ':' symbol
        const symbol = this.text();
        this.symbols.push(symbol);
        return symbol;
      }
      case 0x3b: // ';' symbol link
        return this.link(this.symbols, this.int());
      case 0x40: // '@' object link
        return this.link(this.objects, this.int());
      case 0x49: {
        // 'I' instance variables (encoding) of the following object
        const object = this.value(depth + 1);
        this.pairs(this.length(2), depth);
        return object;
      }
      case 0x5b: {
        // '[' array
        const count = this.length(1);
        const array: unknown[] = this.register([]);
        for (let i = 0; i < count; i++) {
          array.push(this.value(depth + 1));
        }
        return array;
      }
      case 0x7b: // '{' hash
      case 0x7d: {
        // '}' hash with default value, the default is ignored
        const count = this.length(2);
        const hash = this.register({});
        this.pairs(count, depth, hash);
        if (type === 0x7d) {
          this.value(depth + 1);
        }
        return hash;
      }
      // The remaining types are skipped, their values are not used.
      case 0x43: // 'C' subclass of String, Regexp, Array or Hash
        this.value(depth + 1);
        return this.value(depth + 1);
      case 0x66: // 'f' float
        return this.register(Number.parseFloat(this.text()));
      case 0x6c: {
        // 'l' bignum
        const sign = this.byte() === 0x2d ? -1 : 1;
        const length = this.length(2) * 2;
        let sum = 0;
        for (let i = 0; i < length; i++) {
          sum += this.byte() * sign * 256 ** i;
        }
        return this.register(sum);
      }
      case 0x2f: // '/' regexp
        this.bytes();
        this.byte();
        return this.register({});
      case 0x63: // 'c' class
      case 0x6d: // 'm' module
      case 0x4d: // 'M' old class or module
        this.bytes();
        return this.register({});
      case 0x75: // 'u' custom format
        this.value(depth + 1);
        this.bytes();
        return this.register({});
      case 0x55: {
        // 'U' custom format
        this.value(depth + 1);
        const object = this.register({});
        this.value(depth + 1);
        return object;
      }
      case 0x6f: {
        // 'o' object
        this.value(depth + 1);
        const object = this.register({});
        this.pairs(this.length(2), depth);
        return object;
      }
      case 0x53: {
        // 'S' struct
        this.value(depth + 1);
        const count = this.length(2);
        const struct = this.register({});
        this.pairs(count, depth, struct);
        return struct;
      }
      default:
        throw new Error(`Unsupported Marshal type 0x${type.toString(16)}`);
    }
  }
}

/**
 * Decodes Ruby Marshal 4.8 data into plain values. Symbols become strings and
 * hashes become objects keyed by string or number keys. Class, object and
 * custom-format values become empty objects.
 */
export function parseMarshal(buf: Uint8Array): unknown {
  return new MarshalReader(buf).read();
}
