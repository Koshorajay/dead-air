// Tiny big-endian byte writer/reader used by the bulletin codec.

export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeError';
  }
}

const encoder = new TextEncoder();
// ignoreBOM keeps a leading U+FEFF as part of the text instead of dropping it.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });

/**
 * UTF-8 encode `s`, cut to at most `maxBytes` without splitting a character. Linear in the length of `s`.
 * A lone surrogate is encoded as U+FFFD (3 bytes) by the platform.
 */
export function utf8Truncate(s: string, maxBytes: number): Uint8Array {
  const full = encoder.encode(s);
  if (full.length <= maxBytes) return full;
  let end = maxBytes;
  // A continuation byte (10xxxxxx) at `end` means the cut is inside a character: back up to its first byte.
  while (end > 0 && (full[end] & 0xc0) === 0x80) end--;
  return full.slice(0, end);
}

/** True if `s` has no lone surrogate (so it survives UTF-8 unchanged). */
export function isWellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}

function checkInt(v: number, min: number, max: number, what: string): void {
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new RangeError(`${what} out of range: ${v} (allowed ${min}..${max})`);
  }
}

export class ByteWriter {
  private readonly buf: number[] = [];

  u8(v: number): this {
    checkInt(v, 0, 0xff, 'u8');
    this.buf.push(v);
    return this;
  }

  u16(v: number): this {
    checkInt(v, 0, 0xffff, 'u16');
    this.buf.push(v >>> 8, v & 0xff);
    return this;
  }

  i16(v: number): this {
    checkInt(v, -0x8000, 0x7fff, 'i16');
    return this.u16(v & 0xffff);
  }

  u32(v: number): this {
    checkInt(v, 0, 0xffffffff, 'u32');
    this.buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
    return this;
  }

  i32(v: number): this {
    checkInt(v, -0x80000000, 0x7fffffff, 'i32');
    return this.u32(v >>> 0);
  }

  bytes(b: Uint8Array): this {
    for (const x of b) this.buf.push(x);
    return this;
  }

  /** Length-prefixed (u8) UTF-8 string, truncated to `maxBytes`. */
  str(s: string, maxBytes: number): this {
    const b = utf8Truncate(s, Math.min(maxBytes, 0xff));
    this.u8(b.length);
    return this.bytes(b);
  }

  get length(): number {
    return this.buf.length;
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

export class ByteReader {
  private pos = 0;

  constructor(private readonly b: Uint8Array) {}

  private need(n: number): void {
    if (this.pos + n > this.b.length) throw new DecodeError('Bulletin is truncated');
  }

  u8(): number {
    this.need(1);
    return this.b[this.pos++];
  }

  u16(): number {
    this.need(2);
    const v = (this.b[this.pos] << 8) | this.b[this.pos + 1];
    this.pos += 2;
    return v;
  }

  i16(): number {
    const v = this.u16();
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  u32(): number {
    this.need(4);
    const b = this.b;
    const p = this.pos;
    const v = b[p] * 0x1000000 + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
    this.pos += 4;
    return v;
  }

  i32(): number {
    const v = this.u32();
    return v >= 0x80000000 ? v - 0x100000000 : v;
  }

  bytes(n: number): Uint8Array {
    this.need(n);
    const out = this.b.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  str(): string {
    const n = this.u8();
    try {
      return decoder.decode(this.bytes(n));
    } catch (e) {
      if (e instanceof DecodeError) throw e;
      throw new DecodeError('Text is not valid UTF-8');
    }
  }

  get offset(): number {
    return this.pos;
  }

  get remaining(): number {
    return this.b.length - this.pos;
  }
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error('Invalid hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
