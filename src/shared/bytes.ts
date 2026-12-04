// Tiny big-endian byte writer/reader used by the bulletin codec.

export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeError';
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** UTF-8 encode `s`, dropping whole characters from the end until it fits in `maxBytes`. */
export function utf8Truncate(s: string, maxBytes: number): Uint8Array {
  const full = encoder.encode(s);
  if (full.length <= maxBytes) return full;
  const chars = Array.from(s);
  while (chars.length > 0 && encoder.encode(chars.join('')).length > maxBytes) chars.pop();
  return encoder.encode(chars.join(''));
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
    return decoder.decode(this.bytes(n));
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
