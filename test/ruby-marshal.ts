import { isBoolean, isString } from '@sindresorhus/is';

function marshalInt(n: number): number[] {
  if (n === 0) {
    return [0];
  }
  if (n > 0 && n < 123) {
    return [n + 5];
  }
  if (n < 0 && n > -124) {
    return [(n - 5) & 0xff];
  }
  const bytes: number[] = [];
  let rest = n;
  while (rest !== 0 && rest !== -1) {
    bytes.push(rest & 0xff);
    rest >>= 8;
  }
  return [n < 0 ? 256 - bytes.length : bytes.length, ...bytes];
}

/**
 * Encodes nil, booleans, fixnums, UTF-8 strings, arrays and hashes with symbol
 * keys the way Ruby's `Marshal.dump` does.
 */
export function rubyMarshal(data: unknown): Buffer {
  const symbols = new Map<string, number>();
  const out: number[] = [4, 8];

  function writeSymbol(name: string): void {
    const index = symbols.get(name);
    if (index !== undefined) {
      out.push(0x3b, ...marshalInt(index));
      return;
    }
    symbols.set(name, symbols.size);
    const bytes = [...Buffer.from(name)];
    out.push(0x3a, ...marshalInt(bytes.length), ...bytes);
  }

  function write(value: unknown): void {
    if (value === null) {
      out.push(0x30);
    } else if (isBoolean(value)) {
      out.push(value ? 0x54 : 0x46);
    } else if (typeof value === 'number') {
      out.push(0x69, ...marshalInt(value));
    } else if (isString(value)) {
      const bytes = [...Buffer.from(value)];
      out.push(0x49, 0x22, ...marshalInt(bytes.length), ...bytes);
      out.push(...marshalInt(1));
      writeSymbol('E');
      out.push(0x54);
    } else if (Array.isArray(value)) {
      out.push(0x5b, ...marshalInt(value.length));
      for (const item of value) {
        write(item);
      }
    } else {
      const entries = Object.entries(value as object);
      out.push(0x7b, ...marshalInt(entries.length));
      for (const [key, item] of entries) {
        writeSymbol(key);
        write(item);
      }
    }
  }

  write(data);
  return Buffer.from(out);
}
