// Echo: a tiny packet a phone sends back after a bulletin ("I am safe", "need water", …).
// Anonymous and unauthenticated: anyone can make one, so receivers must show them as unverified.
//
// Layout (big-endian), 15 bytes with a location, 10 without:
//   0      u8   magic 0xEC (bulletin frames use 0xDA)
//   1      u8   version (high nibble, 1) · flags (bit0 has location, bit1 drill, bits 2-3 reserved = 0)
//   2      u8   bit7 reserved = 0 · status (bits 6-4, 0..4) · household-1 (bits 3-0, 0..14)
//   3..5   u24  random anonymous id
//   6..7   u16  minutes since the bulletin was issued (saturates at 65535)
//   8..12  40 bits, only if bit0: lat (18 bits) · lon (19 bits) · 3 zero bits; both in 0.001° steps
//   last 2 u16  CRC-16/CCITT-FALSE over every earlier byte

import { DecodeError } from './bytes';
import { crc16 } from './crc';
import { FRAME_MAGIC } from './frames';

export const ECHO_MAGIC = 0xec;
export const ECHO_VERSION = 1;
export const ECHO_STATUSES = ['safe', 'water', 'food', 'medical', 'rescue'] as const;
export type EchoStatus = (typeof ECHO_STATUSES)[number];
export const ECHO_MAX_HOUSEHOLD = 15;
export const ECHO_BYTES_WITH_LOCATION = 15;
export const ECHO_BYTES_WITHOUT_LOCATION = 10;
export const ECHO_MAX_MINUTES = 0xffff;
export const ECHO_MAX_ID = 0xffffff;

const LOC_STEP = 1000; // steps per degree: 0.001° is about 110 m of latitude
const LAT_MAX_Q = 180 * LOC_STEP;
const LON_MAX_Q = 360 * LOC_STEP;
const TWO_POW_22 = 2 ** 22;

export interface EchoPacket {
  status: EchoStatus;
  /** 1..15 people. */
  household: number;
  /** Anonymous random 24-bit id. */
  id: number;
  /** Minutes since the bulletin was issued, 0..65535. */
  minutesSinceBulletin: number;
  drill: boolean;
  /** Already rounded to 0.001° when decoded. */
  location: { lat: number; lon: number } | null;
}

function checkInt(v: number, min: number, max: number, what: string): void {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${what} out of range: ${v} (allowed ${min}..${max})`);
}

function latQ(lat: number): number {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new RangeError(`Latitude out of range: ${lat}`);
  return Math.round((lat + 90) * LOC_STEP);
}

function lonQ(lon: number): number {
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new RangeError(`Longitude out of range: ${lon}`);
  return Math.round((lon + 180) * LOC_STEP);
}

/** Round a position to the precision Echo sends (about 110 m). */
export function quantizeLocation(lat: number, lon: number): { lat: number; lon: number } {
  return { lat: latQ(lat) / LOC_STEP - 90, lon: lonQ(lon) / LOC_STEP - 180 };
}

export function encodeEcho(p: EchoPacket): Uint8Array {
  const status = ECHO_STATUSES.indexOf(p.status);
  if (status < 0) throw new RangeError(`Unknown status: ${String(p.status)}`);
  checkInt(p.household, 1, ECHO_MAX_HOUSEHOLD, 'household');
  checkInt(p.id, 0, ECHO_MAX_ID, 'id');
  checkInt(p.minutesSinceBulletin, 0, ECHO_MAX_MINUTES, 'minutesSinceBulletin');

  const out: number[] = [
    ECHO_MAGIC,
    (ECHO_VERSION << 4) | (p.drill ? 2 : 0) | (p.location ? 1 : 0),
    (status << 4) | (p.household - 1),
    (p.id >>> 16) & 0xff,
    (p.id >>> 8) & 0xff,
    p.id & 0xff,
    p.minutesSinceBulletin >>> 8,
    p.minutesSinceBulletin & 0xff,
  ];
  if (p.location) {
    // 37 bits do not fit a JS bitwise int, so pack with plain arithmetic.
    const v = latQ(p.location.lat) * TWO_POW_22 + lonQ(p.location.lon) * 8;
    const hi = Math.floor(v / 2 ** 32);
    const lo = v % 2 ** 32;
    out.push(hi, (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
  }
  const crc = crc16(Uint8Array.from(out));
  out.push(crc >>> 8, crc & 0xff);
  return Uint8Array.from(out);
}

/** Decode an Echo packet. Throws `DecodeError` (and nothing else) for anything that is not a valid packet. */
export function decodeEcho(raw: Uint8Array): EchoPacket {
  if (!(raw instanceof Uint8Array) || raw.length < ECHO_BYTES_WITHOUT_LOCATION) throw new DecodeError('Echo packet is too short');
  if (raw[0] !== ECHO_MAGIC) throw new DecodeError('Not an Echo packet');
  const version = raw[1] >> 4;
  if (version !== ECHO_VERSION) throw new DecodeError(`Unsupported Echo version ${version}`);
  const flags = raw[1] & 0x0f;
  if (flags & 0x0c) throw new DecodeError('Reserved Echo flags are set');
  const hasLocation = (flags & 1) === 1;
  const expected = hasLocation ? ECHO_BYTES_WITH_LOCATION : ECHO_BYTES_WITHOUT_LOCATION;
  if (raw.length !== expected) throw new DecodeError('Echo packet has the wrong length');
  const crcAt = expected - 2;
  if (crc16(raw.subarray(0, crcAt)) !== ((raw[crcAt] << 8) | raw[crcAt + 1])) throw new DecodeError('Echo packet is damaged');

  if (raw[2] & 0x80) throw new DecodeError('Reserved Echo bit is set');
  const status = (raw[2] >> 4) & 0x07;
  if (status >= ECHO_STATUSES.length) throw new DecodeError(`Unknown Echo status ${status}`);
  const household = (raw[2] & 0x0f) + 1;
  if (household > ECHO_MAX_HOUSEHOLD) throw new DecodeError('Household size is out of range');

  let location: EchoPacket['location'] = null;
  if (hasLocation) {
    const lo = raw[9] * 0x1000000 + ((raw[10] << 16) | (raw[11] << 8) | raw[12]);
    const v = raw[8] * 2 ** 32 + lo;
    if (v % 8 !== 0) throw new DecodeError('Reserved location bits are set');
    const la = Math.floor(v / TWO_POW_22);
    const lq = Math.floor(v / 8) % 2 ** 19;
    if (la > LAT_MAX_Q || lq > LON_MAX_Q) throw new DecodeError('Location is out of range');
    location = { lat: la / LOC_STEP - 90, lon: lq / LOC_STEP - 180 };
  }

  return {
    status: ECHO_STATUSES[status],
    household,
    id: (raw[3] << 16) | (raw[4] << 8) | raw[5],
    minutesSinceBulletin: (raw[6] << 8) | raw[7],
    drill: (flags & 2) === 2,
    location,
  };
}

/** A fresh anonymous id. Never derived from the device. */
export function newEchoId(fill: (a: Uint8Array<ArrayBuffer>) => ArrayLike<number> = (a) => crypto.getRandomValues(a)): number {
  const b = fill(new Uint8Array(3));
  return (b[0] << 16) | (b[1] << 8) | b[2];
}

/** Whole minutes between the bulletin's issue time and now, clamped to 0..65535. */
export function minutesSince(issuedAtMs: number, nowMs: number): number {
  const m = Math.floor((nowMs - issuedAtMs) / 60000);
  return Number.isFinite(m) ? Math.max(0, Math.min(ECHO_MAX_MINUTES, m)) : 0;
}

export type Payload = { kind: 'bulletin' } | { kind: 'echo'; packet: EchoPacket } | { kind: 'unknown' };

/** Sort a received payload by its first byte. Never throws. */
export function classifyPayload(raw: Uint8Array): Payload {
  if (raw.length > 0 && raw[0] === FRAME_MAGIC) return { kind: 'bulletin' };
  try {
    return { kind: 'echo', packet: decodeEcho(raw) };
  } catch (err) {
    if (err instanceof DecodeError) return { kind: 'unknown' };
    throw err;
  }
}
