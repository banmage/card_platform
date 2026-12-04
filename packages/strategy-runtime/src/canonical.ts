import { sha256 } from '@noble/hashes/sha2.js';
import { StrategyError } from './errors';

const encoder = new TextEncoder();

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

function asciiBytes(value: string): Uint8Array {
  return encoder.encode(value);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
    throw new StrategyError('INVALID_ARGUMENT', 'Invalid hexadecimal string');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? asciiBytes(input) : input;
  return bytesToHex(sha256(bytes));
}

export function sha256Checksum(input: string | Uint8Array): string {
  return `sha256:${sha256Hex(input)}`;
}

export function utf8(input: string): Uint8Array {
  return encoder.encode(input);
}

export function utf8Decode(input: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(input);
}

/**
 * Strict JSON reader used for strategy packages and profiles.
 *
 * Compared with JSON.parse it rejects duplicate keys, floating point numbers
 * and integers outside the safe range. Those are all forbidden by the
 * canonical parameters / package identity rules in the specification.
 */
export function parseJsonStrict(text: string): JsonValue {
  let index = 0;

  function error(message: string): never {
    throw new StrategyError('JSON_INVALID', `${message} at offset ${index}`);
  }

  function skipWhitespace(): void {
    while (index < text.length && /\s/.test(text[index] ?? '')) index += 1;
  }

  function parseString(): string {
    const start = index;
    if (text[index] !== '"') error('Expected string');
    index += 1;
    while (index < text.length) {
      const char = text[index];
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '"') {
        index += 1;
        const token = text.slice(start, index);
        try {
          return JSON.parse(token) as string;
        } catch {
          error('Invalid string escape');
        }
      }
      if (char === '\n' || char === '\r') error('Unescaped newline in string');
      index += 1;
    }
    error('Unterminated string');
  }

  function parseNumber(): number {
    const start = index;
    if (text[index] === '-') index += 1;
    if (text[index] === '0') {
      index += 1;
    } else if (/[1-9]/.test(text[index] ?? '')) {
      while (/[0-9]/.test(text[index] ?? '')) index += 1;
    } else {
      error('Invalid number');
    }
    if (text[index] === '.' || text[index] === 'e' || text[index] === 'E') {
      error('Floating point values are not allowed');
    }
    const value = Number(text.slice(start, index));
    if (!Number.isSafeInteger(value)) error('Integer exceeds the safe range');
    return value;
  }

  function parseValue(): JsonValue {
    skipWhitespace();
    const char = text[index];
    if (char === '{') return parseObject();
    if (char === '[') return parseArray();
    if (char === '"') return parseString();
    if (char === 't') {
      if (text.slice(index, index + 4) !== 'true') error('Invalid token');
      index += 4;
      return true;
    }
    if (char === 'f') {
      if (text.slice(index, index + 5) !== 'false') error('Invalid token');
      index += 5;
      return false;
    }
    if (char === 'n') {
      if (text.slice(index, index + 4) !== 'null') error('Invalid token');
      index += 4;
      return null;
    }
    if (char === '-' || /[0-9]/.test(char ?? '')) return parseNumber();
    error('Unexpected character');
  }

  function parseObject(): JsonValue {
    index += 1;
    skipWhitespace();
    const result: { [key: string]: JsonValue } = Object.create(null) as {
      [key: string]: JsonValue;
    };
    if (text[index] === '}') {
      index += 1;
      return result;
    }
    for (;;) {
      skipWhitespace();
      const key = parseString();
      if (Object.prototype.hasOwnProperty.call(result, key)) {
        error(`Duplicate object key ${JSON.stringify(key)}`);
      }
      skipWhitespace();
      if (text[index] !== ':') error('Expected colon');
      index += 1;
      result[key] = parseValue();
      skipWhitespace();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === '}') {
        index += 1;
        return result;
      }
      error('Expected comma or closing brace');
    }
  }

  function parseArray(): JsonValue {
    index += 1;
    skipWhitespace();
    const result: JsonValue[] = [];
    if (text[index] === ']') {
      index += 1;
      return result;
    }
    for (;;) {
      result.push(parseValue());
      skipWhitespace();
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      if (text[index] === ']') {
        index += 1;
        return result;
      }
      error('Expected comma or closing bracket');
    }
  }

  const value = parseValue();
  skipWhitespace();
  if (index !== text.length) error('Trailing content');
  return value;
}

function compareCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, (char) => char.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right, (char) => char.codePointAt(0) ?? 0);
  const length = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftPoints[index] ?? 0) - (rightPoints[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return leftPoints.length - rightPoints.length;
}

/**
 * Canonical JSON per Strategy Package & Profile v0.2 §3.3:
 * UTF-8 keys sorted by Unicode code point, no whitespace, integers/booleans/
 * strings only. Arrays keep their order.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new StrategyError('INVALID_ARGUMENT', 'Canonical JSON only allows safe integers');
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).sort(([left], [right]) =>
      compareCodePoints(left, right),
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  throw new StrategyError('INVALID_ARGUMENT', `Unsupported JSON value: ${typeof value}`);
}

export function checksumOf(value: JsonValue): string {
  return sha256Checksum(canonicalJson(value));
}
