// The DEAD AIR bulletin: a compact, versioned binary format small enough to send
// as a few seconds of sound. Coordinates are stored as small offsets from an origin,
// messages as phrase codes (rendered in each phone's own language).
//
// Layout (big-endian):
//   u8  version
//   u8  flags        bit0 drill · bit1 signed · bit2 has next-broadcast · bits4-5 severity
//   u16 issuerId     u16 serial
//   u32 issuedAt     minutes since 2020-01-01T00:00Z
//   u16 validMinutes
//   u8  hazard
//   i32 originLat    i32 originLon   (×1e5 degrees)
//   u8  nZone        nZone × (i16 dLat, i16 dLon)   (×1e4 degrees from origin)
//   u8  nPlaces      nPlaces × (u8 type<<4|flags, i16 dLat, i16 dLon, u8 len, label…)
//   u8  nMessages    nMessages × (u16 kind<<14|code, param…)
//   [u16 nextBroadcast  minutes after issuedAt]
//   u16 crc16 of everything above
//   [64-byte Ed25519 signature over everything above, when signed]

import { ByteReader, ByteWriter, DecodeError, concatBytes, isWellFormed } from './bytes';
import { crc16 } from './crc';
import { DEFAULT_FRAME_BYTES, FRAME_HEADER_BYTES, MAX_FRAMES } from './frames';
import { centroid, type LatLon } from './geo';
import { phraseDef, type ParamKind } from './i18n';

export const BULLETIN_VERSION = 1;
export const EPOCH_MS = Date.UTC(2020, 0, 1);
export const SIGNATURE_BYTES = 64;
/** Largest bulletin that fits in 16 frames of 48 data bytes (frames.ts). */
export const MAX_BULLETIN_BYTES = MAX_FRAMES * (DEFAULT_FRAME_BYTES - FRAME_HEADER_BYTES);
const ORIGIN_SCALE = 1e5;
const DELTA_SCALE = 1e4;

export const LIMITS = {
  zonePoints: 24,
  places: 12,
  messages: 12,
  labelBytes: 20,
  textParamBytes: 24,
} as const;

const KIND_TO_BITS: Record<ParamKind, number> = { none: 0, time: 1, number: 2, text: 3 };
const BITS_TO_KIND: ParamKind[] = ['none', 'time', 'number', 'text'];

export type Severity = 0 | 1 | 2 | 3;

export interface Place {
  type: number;
  lat: number;
  lon: number;
  open: boolean;
  pets: boolean;
  accessible: boolean;
  power: boolean;
  label?: string;
}

export interface Message {
  code: number;
  /** Unix ms for time phrases, a number, or short text. */
  param?: number | string;
  /** Filled in by the decoder so unknown codes can still be displayed. */
  kind?: ParamKind;
}

export interface Bulletin {
  issuerId: number;
  serial: number;
  /** Unix ms (stored with minute precision). */
  issuedAt: number;
  validMinutes: number;
  hazard: number;
  severity: Severity;
  drill: boolean;
  zone: LatLon[];
  places: Place[];
  messages: Message[];
  /** Unix ms of the next scheduled broadcast, if announced. */
  nextBroadcastAt?: number;
}

export interface DecodedBulletin {
  bulletin: Bulletin;
  /** The bytes covered by the CRC and the signature. */
  signedBytes: Uint8Array;
  signature?: Uint8Array;
  signed: boolean;
  /** Total encoded size, including any signature. */
  size: number;
}

const toMinutes = (ms: number) => Math.round((ms - EPOCH_MS) / 60000);
const fromMinutes = (min: number) => EPOCH_MS + min * 60000;

export class BulletinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulletinError';
  }
}

function validate(b: Bulletin): void {
  if (b.zone.length > LIMITS.zonePoints) throw new BulletinError(`Danger zone has too many points (max ${LIMITS.zonePoints})`);
  if (b.places.length > LIMITS.places) throw new BulletinError(`Too many places (max ${LIMITS.places})`);
  if (b.messages.length > LIMITS.messages) throw new BulletinError(`Too many messages (max ${LIMITS.messages})`);
  if (!Number.isFinite(b.issuedAt) || b.issuedAt < EPOCH_MS) throw new BulletinError('Issue time is before 2020');
  if (toMinutes(b.issuedAt) > 0xffffffff) throw new BulletinError('Issue time is too far in the future');
  for (const [name, v, max] of [['issuerId', b.issuerId, 0xffff], ['serial', b.serial, 0xffff], ['hazard', b.hazard, 0xff]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > max) throw new BulletinError(`Invalid ${name} ${v} (allowed 0 to ${max})`);
  }
  const valid = Math.round(b.validMinutes);
  if (!(valid >= 1 && valid <= 0xffff)) throw new BulletinError(`Valid time must be 1 to 65535 minutes, got ${b.validMinutes}`);
  if (b.nextBroadcastAt !== undefined) {
    const after = toMinutes(b.nextBroadcastAt) - toMinutes(b.issuedAt);
    if (!(after >= 0 && after <= 0xffff)) throw new BulletinError('Next broadcast must be 0 to 65535 minutes after the issue time');
  }
  for (const [lat, lon] of [...b.zone, ...b.places.map((p) => [p.lat, p.lon] as LatLon)]) {
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw new BulletinError(`Invalid coordinate ${lat}, ${lon}`);
  }
  if (!Number.isInteger(b.severity) || b.severity < 0 || b.severity > 3) throw new BulletinError(`Invalid severity ${b.severity}`);
  for (const p of b.places) {
    if (!Number.isInteger(p.type) || p.type < 0 || p.type > 15) throw new BulletinError(`Invalid place type ${p.type}`);
    if (p.label !== undefined && !isWellFormed(p.label)) throw new BulletinError('A place name has a broken character (lone surrogate)');
  }
  for (const m of b.messages) if (!Number.isInteger(m.code) || m.code < 0 || m.code > 0x3fff) throw new BulletinError(`Invalid phrase code ${m.code}`);
}

/** Encode everything the signature covers: the body plus its CRC. */
export function encodeSignedPart(b: Bulletin, willSign: boolean): Uint8Array {
  validate(b);
  const w = new ByteWriter();
  w.u8(BULLETIN_VERSION);
  const hasNext = b.nextBroadcastAt !== undefined;
  w.u8((b.drill ? 1 : 0) | (willSign ? 2 : 0) | (hasNext ? 4 : 0) | ((b.severity & 3) << 4));
  w.u16(b.issuerId);
  w.u16(b.serial);
  const issuedMin = toMinutes(b.issuedAt);
  w.u32(issuedMin);
  w.u16(Math.round(b.validMinutes));
  w.u8(b.hazard);

  const anchors: LatLon[] = b.zone.length ? b.zone : b.places.map((p) => [p.lat, p.lon]);
  const origin = anchors.length ? centroid(anchors) : ([0, 0] as LatLon);
  const oLat = Math.round(origin[0] * ORIGIN_SCALE);
  const oLon = Math.round(origin[1] * ORIGIN_SCALE);
  w.i32(oLat).i32(oLon);
  const o: LatLon = [oLat / ORIGIN_SCALE, oLon / ORIGIN_SCALE];

  const writeOffset = (lat: number, lon: number) => {
    let dLonDeg = lon - o[1];
    if (dLonDeg > 180) dLonDeg -= 360;
    if (dLonDeg < -180) dLonDeg += 360;
    const dLat = Math.round((lat - o[0]) * DELTA_SCALE);
    const dLon = Math.round(dLonDeg * DELTA_SCALE);
    if (Math.abs(dLat) > 0x7fff || Math.abs(dLon) > 0x7fff) {
      throw new BulletinError('Everything must be within about 350 km of the danger zone');
    }
    w.i16(dLat).i16(dLon);
  };

  w.u8(b.zone.length);
  for (const [lat, lon] of b.zone) writeOffset(lat, lon);

  w.u8(b.places.length);
  for (const p of b.places) {
    const flags = (p.open ? 1 : 0) | (p.pets ? 2 : 0) | (p.accessible ? 4 : 0) | (p.power ? 8 : 0);
    w.u8(((p.type & 15) << 4) | flags);
    writeOffset(p.lat, p.lon);
    w.str(p.label ?? '', LIMITS.labelBytes);
  }

  w.u8(b.messages.length);
  for (const m of b.messages) {
    const kind = phraseDef(m.code)?.param ?? m.kind ?? 'none';
    w.u16((KIND_TO_BITS[kind] << 14) | m.code);
    if (kind === 'time') {
      // A time before the issue time is sent as the issue time. A time too far ahead cannot be sent.
      const after = Math.max(0, toMinutes(Number(m.param ?? b.issuedAt)) - issuedMin);
      if (!(after <= 0xffff)) throw new BulletinError('A time in a message must be within 65535 minutes of the issue time');
      w.u16(after);
    }
    else if (kind === 'number') {
      const n = Math.round(Number(m.param ?? 0));
      if (!(n >= 0 && n <= 0xffff)) throw new BulletinError(`Number parameter must be 0 to 65535, got ${m.param}`);
      w.u16(n);
    }
    else if (kind === 'text') {
      const text = String(m.param ?? '');
      if (!isWellFormed(text)) throw new BulletinError('A message detail has a broken character (lone surrogate)');
      w.str(text, LIMITS.textParamBytes);
    }
  }

  if (hasNext) w.u16(toMinutes(b.nextBroadcastAt!) - issuedMin);

  const body = w.finish();
  const size = body.length + 2 + (willSign ? SIGNATURE_BYTES : 0);
  if (size > MAX_BULLETIN_BYTES) throw new BulletinError(`Bulletin is ${size} bytes; at most ${MAX_BULLETIN_BYTES} fit in ${MAX_FRAMES} frames. Remove a place, a message or some text.`);
  const crc = crc16(body);
  return concatBytes(body, new Uint8Array([crc >>> 8, crc & 0xff]));
}

/** Encode a bulletin, appending the signature if one is given. */
export function encodeBulletin(b: Bulletin, signature?: Uint8Array): Uint8Array {
  if (signature && signature.length !== SIGNATURE_BYTES) throw new BulletinError('Signature must be 64 bytes');
  const signedPart = encodeSignedPart(b, signature !== undefined);
  return signature ? concatBytes(signedPart, signature) : signedPart;
}

export function decodeBulletin(bytes: Uint8Array): DecodedBulletin {
  const r = new ByteReader(bytes);
  const version = r.u8();
  if (version !== BULLETIN_VERSION) throw new DecodeError(`Unsupported bulletin version ${version}`);
  const flags = r.u8();
  const drill = (flags & 1) !== 0;
  const signed = (flags & 2) !== 0;
  const hasNext = (flags & 4) !== 0;
  const severity = ((flags >> 4) & 3) as Severity;
  const issuerId = r.u16();
  const serial = r.u16();
  const issuedMin = r.u32();
  const validMinutes = r.u16();
  const hazard = r.u8();
  const o: LatLon = [r.i32() / ORIGIN_SCALE, r.i32() / ORIGIN_SCALE];
  if (!(Math.abs(o[0]) <= 90) || !(Math.abs(o[1]) <= 180)) throw new DecodeError('Bulletin origin is outside the Earth');

  const readPoint = (): LatLon => {
    // Rounding to 1e-4° can push a point at the pole just past 90°, so clamp.
    const lat = Math.min(90, Math.max(-90, o[0] + r.i16() / DELTA_SCALE));
    let lon = o[1] + r.i16() / DELTA_SCALE;
    if (lon > 180) lon -= 360;
    if (lon < -180) lon += 360;
    return [round6(lat), round6(lon)];
  };

  const zone: LatLon[] = [];
  const nZone = r.u8();
  for (let i = 0; i < nZone; i++) zone.push(readPoint());

  const places: Place[] = [];
  const nPlaces = r.u8();
  for (let i = 0; i < nPlaces; i++) {
    const tf = r.u8();
    const [lat, lon] = readPoint();
    const label = r.str();
    places.push({
      type: tf >> 4,
      lat,
      lon,
      open: (tf & 1) !== 0,
      pets: (tf & 2) !== 0,
      accessible: (tf & 4) !== 0,
      power: (tf & 8) !== 0,
      ...(label ? { label } : {}),
    });
  }

  const messages: Message[] = [];
  const nMessages = r.u8();
  for (let i = 0; i < nMessages; i++) {
    const head = r.u16();
    const kind = BITS_TO_KIND[head >> 14];
    const code = head & 0x3fff;
    const m: Message = { code, kind };
    if (kind === 'time') m.param = fromMinutes(issuedMin + r.u16());
    else if (kind === 'number') m.param = r.u16();
    else if (kind === 'text') m.param = r.str();
    messages.push(m);
  }

  const nextBroadcastAt = hasNext ? fromMinutes(issuedMin + r.u16()) : undefined;
  const bodyEnd = r.offset;
  const crc = r.u16();
  if (crc16(bytes.subarray(0, bodyEnd)) !== crc) throw new DecodeError('Bulletin checksum does not match');
  const signedBytes = bytes.slice(0, bodyEnd + 2);
  const signature = signed ? r.bytes(SIGNATURE_BYTES) : undefined;
  if (r.remaining !== 0) throw new DecodeError('Unexpected bytes after bulletin');

  const bulletin: Bulletin = {
    issuerId,
    serial,
    issuedAt: fromMinutes(issuedMin),
    validMinutes,
    hazard,
    severity,
    drill,
    zone,
    places,
    messages,
    ...(nextBroadcastAt !== undefined ? { nextBroadcastAt } : {}),
  };
  return { bulletin, signedBytes, signature, signed, size: bytes.length };
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

export function isExpired(b: Bulletin, now = Date.now()): boolean {
  return now > b.issuedAt + b.validMinutes * 60000;
}
