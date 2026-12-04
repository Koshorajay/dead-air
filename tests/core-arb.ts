// Generators and a reference model for the core property tests (see .kiro/specs/core-verification).
//
// `oracle` is the specification of the encoder written a second time, in the simplest way, from
// requirements A1 and B1. The property tests compare the real codec against it.

import fc from 'fast-check';
import {
  EPOCH_MS,
  LIMITS,
  MAX_BULLETIN_BYTES,
  SIGNATURE_BYTES,
  type Bulletin,
  type Message,
  type Place,
  type Severity,
} from '../src/shared/bulletin';
import { centroid, wrapLon, type LatLon } from '../src/shared/geo';
import { phraseDef, PHRASES, type ParamKind } from '../src/shared/i18n';

// ---------------------------------------------------------------- run settings

/** `FC_RUNS` scales every property (default 1). `FC_SEED` replays a run. */
const scale = Number(process.env.FC_RUNS) > 0 ? Number(process.env.FC_RUNS) : 1;
const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : undefined;
export const runs = (n: number): fc.Parameters<unknown> => ({ numRuns: Math.max(1, Math.round(n * scale)), ...(seed !== undefined ? { seed } : {}) });

// ---------------------------------------------------------------- strings

const encoder = new TextEncoder();
const scalar = fc
  .integer({ min: 0, max: 0x10ffff - 0x800 })
  .map((n) => String.fromCodePoint(n >= 0xd800 ? n + 0x800 : n));
const special = fc.constantFrom('\uFEFF', '\u0000', '\u200d', '\u202e', 'é', 'ß', '日', '本', 'ا', '🔥', '👨‍👩‍👧', '\u{10FFFF}', '\uFFFD', ' ', '"', '<', '\\');
const unit = fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 0x20, max: 0x7e }).map((n) => String.fromCharCode(n)) }, { weight: 2, arbitrary: special }, { weight: 2, arbitrary: scalar });

/** Text made only of valid Unicode scalar values, so it should survive the wire. */
export const wellFormedText = (maxChars = 40): fc.Arbitrary<string> => fc.string({ unit, maxLength: maxChars });

/** Any UTF-16 string, including lone surrogates. (fast-check's 'binary' unit never makes one, so this builds code units by hand.) */
const loneSurrogate = fc.oneof(fc.integer({ min: 0xd800, max: 0xdbff }), fc.integer({ min: 0xdc00, max: 0xdfff })).map((n) => String.fromCharCode(n));
export const anyText = (maxChars = 40): fc.Arbitrary<string> => fc.string({ unit: fc.oneof({ weight: 3, arbitrary: unit }, { weight: 1, arbitrary: loneSurrogate }), maxLength: maxChars });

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

/** Longest prefix of whole code points that fits `maxBytes` of UTF-8. */
export function cutUtf8(s: string, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of s) {
    const n = encoder.encode(ch).length;
    if (bytes + n > maxBytes) break;
    out += ch;
    bytes += n;
  }
  return out;
}

const utf8Len = (s: string) => encoder.encode(s).length;

// ---------------------------------------------------------------- coordinates

const normLon = (lon: number) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
const clampLat = (lat: number) => Math.min(90, Math.max(-90, lat));

const centerLat = fc.oneof(
  { weight: 6, arbitrary: fc.double({ min: -90, max: 90, noNaN: true }) },
  { weight: 2, arbitrary: fc.constantFrom(90, -90, 0, 89.99999, -89.99999, 66.5, -66.5) },
);
const centerLon = fc.oneof(
  { weight: 5, arbitrary: fc.double({ min: -180, max: 180, noNaN: true }) },
  { weight: 3, arbitrary: fc.constantFrom(180, -180, 179.99999, -179.99999, 0, 179.9, -179.9) },
  { weight: 2, arbitrary: fc.double({ min: 178, max: 180, noNaN: true }) },
  { weight: 2, arbitrary: fc.double({ min: -180, max: -178, noNaN: true }) },
);
export const centerArb: fc.Arbitrary<LatLon> = fc.tuple(centerLat, centerLon);

/** Points within `spread` degrees of a centre, wrapped across ±180°. With spread ≤ 1.5 every offset from the centroid is under 3°, so the encoder can always reach them. */
export function nearbyPoints(center: LatLon, spread: number, minLen: number, maxLen: number): fc.Arbitrary<LatLon[]> {
  const off = fc.double({ min: -spread, max: spread, noNaN: true });
  return fc.array(fc.tuple(off, off), { minLength: minLen, maxLength: maxLen, size: 'max' }).map((offs) => offs.map(([a, b]) => [clampLat(center[0] + a), normLon(center[1] + b)] as LatLon));
}

// ---------------------------------------------------------------- messages

const KNOWN = new Map<ParamKind, number[]>();
for (const p of PHRASES) KNOWN.set(p.param, [...(KNOWN.get(p.param) ?? []), p.code]);
const unknownCode = fc.integer({ min: 100, max: 0x3fff }); // phrasebook ends at 34

function messageArb(issuedAt: number, wild: boolean, text: fc.Arbitrary<string>): fc.Arbitrary<Message> {
  const minutesAfter = fc.oneof(
    { weight: 6, arbitrary: fc.integer({ min: 0, max: 0xffff }) },
    { weight: 1, arbitrary: fc.integer({ min: -3000, max: -1 }) }, // before the issue time
    ...(wild ? [{ weight: 1, arbitrary: fc.integer({ min: 0x10000, max: 0x20000 }) }] : []), // too far ahead
  );
  const timeParam = fc.tuple(minutesAfter, fc.integer({ min: 0, max: 59999 })).map(([m, ms]) => issuedAt + m * 60000 + ms);
  const numberParam = fc.oneof(
    { weight: 6, arbitrary: fc.integer({ min: 0, max: 0xffff }) },
    { weight: 1, arbitrary: fc.double({ min: 0, max: 0xffff, noNaN: true }) },
    { weight: 1, arbitrary: fc.constantFrom(65535.4, -0.4, 0.5, 1.5) },
    ...(wild ? [{ weight: 1, arbitrary: fc.constantFrom(-1, 0xffff + 1, 65535.5, -0.5, -100, 1e9) }] : []),
  );
  const textParam = text;
  return fc.oneof(
    fc.constantFrom(...(KNOWN.get('none') ?? [])).map((code) => ({ code })),
    fc.tuple(fc.constantFrom(...(KNOWN.get('time') ?? [])), fc.option(timeParam, { nil: undefined })).map(([code, param]) => ({ code, param })),
    fc.tuple(fc.constantFrom(...(KNOWN.get('text') ?? [])), fc.option(textParam, { nil: undefined })).map(([code, param]) => ({ code, param })),
    // Unknown codes: the kind comes from the message itself, as a phone with an older phrasebook sees it.
    fc.tuple(unknownCode, fc.constant<ParamKind>('none')).map(([code, kind]) => ({ code, kind })),
    fc.tuple(unknownCode, timeParam).map(([code, param]) => ({ code, kind: 'time' as const, param })),
    fc.tuple(unknownCode, numberParam).map(([code, param]) => ({ code, kind: 'number' as const, param })),
    fc.tuple(unknownCode, textParam).map(([code, param]) => ({ code, kind: 'text' as const, param })),
    fc.tuple(unknownCode, fc.option(fc.integer({ min: 0, max: 0xffff }), { nil: undefined })).map(([code, param]) => ({ code, param })),
  );
}

// ---------------------------------------------------------------- bulletins

export interface BulletinOptions {
  /** Degrees around the centre that points are drawn from. */
  spread?: number;
  /** Also produce values outside the encoder's ranges (the codec must then throw BulletinError). */
  wild?: boolean;
  /** Use text that may contain lone surrogates. */
  anyStrings?: boolean;
  /** Fill every list to its limit with long multi-byte text, so sizes reach the 768-byte ceiling. */
  heavy?: boolean;
}

export function bulletinArb(opts: BulletinOptions = {}): fc.Arbitrary<Bulletin> {
  const spread = opts.spread ?? 1.5;
  const wild = opts.wild ?? false;
  const heavy = opts.heavy ?? false;
  const longText = fc.string({ unit: fc.constantFrom('é', '日', '🔥', 'a', '\uFEFF'), minLength: 12, maxLength: 30 });
  const label = heavy ? longText : opts.anyStrings ? anyText(30) : wellFormedText(30);
  const textParam = heavy ? longText : opts.anyStrings ? anyText(30) : wellFormedText(30);
  const place = (center: LatLon): fc.Arbitrary<Place> =>
    fc.tuple(fc.integer({ min: 0, max: 15 }), nearbyPoints(center, spread, 1, 1), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), fc.option(label, { nil: undefined })).map(
      ([type, [p], open, pets, accessible, power, l]) => ({ type, lat: p[0], lon: p[1], open, pets, accessible, power, ...(l !== undefined ? { label: l } : {}) }),
    );

  return fc
    .record({
      center: centerArb,
      issuerId: fc.integer({ min: 0, max: 0xffff }),
      serial: fc.integer({ min: 0, max: 0xffff }),
      issuedAtMin: fc.oneof({ weight: 8, arbitrary: fc.integer({ min: 0, max: 30_000_000 }) }, { weight: 1, arbitrary: fc.constantFrom(0, 0xffffffff, 0xfffffffe) }),
      issuedAtMs: fc.integer({ min: 0, max: 59999 }),
      validMinutes: wild
        ? fc.oneof(fc.integer({ min: 1, max: 0xffff }), fc.double({ min: -5, max: 70000, noNaN: true }), fc.constantFrom(0, 0.4, 0.5, 65535.4, 65535.5, 65536))
        : fc.oneof(fc.integer({ min: 1, max: 0xffff }), fc.double({ min: 0.5, max: 65535.4, noNaN: true })),
      hazard: fc.integer({ min: 0, max: wild ? 400 : 255 }),
      severity: fc.integer({ min: 0, max: wild ? 5 : 3 }),
      drill: fc.boolean(),
      nextOffsetMin: fc.option(wild ? fc.integer({ min: -5, max: 0x10005 }) : fc.integer({ min: 0, max: 0xffff }), { nil: undefined }),
      nextMs: fc.integer({ min: 0, max: 59999 }),
    })
    .chain((r) => {
      const issuedAt = EPOCH_MS + r.issuedAtMin * 60000 + r.issuedAtMs;
      return fc
        .record({
          zone: nearbyPoints(r.center, spread, heavy ? LIMITS.zonePoints : 0, LIMITS.zonePoints),
          places: fc.array(place(r.center), { minLength: heavy ? LIMITS.places : 0, maxLength: LIMITS.places, size: 'max' }),
          messages: fc.array(heavy ? messageArb(issuedAt, wild, textParam).filter((m) => m.kind === 'text' || m.code === 8) : messageArb(issuedAt, wild, textParam), { minLength: heavy ? LIMITS.messages : 0, maxLength: LIMITS.messages, size: 'max' }),
        })
        .map(
          (rest): Bulletin => ({
            issuerId: r.issuerId,
            serial: r.serial,
            issuedAt,
            validMinutes: r.validMinutes,
            hazard: r.hazard,
            severity: r.severity as Severity,
            drill: r.drill,
            ...rest,
            ...(r.nextOffsetMin !== undefined ? { nextBroadcastAt: issuedAt + r.nextOffsetMin * 60000 + r.nextMs } : {}),
          }),
        );
    });
}

// ---------------------------------------------------------------- reference model

export interface Expected {
  bulletin: Bulletin;
  size: number;
}

const isInt = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const minutesOf = (ms: number) => Math.round((ms - EPOCH_MS) / 60000);

function paramKind(m: Message): ParamKind {
  return phraseDef(m.code)?.param ?? m.kind ?? 'none';
}

/** What a correct encoder must do with `b`: the bulletin it must decode to, its size, or `'error'` (BulletinError). */
export function oracle(b: Bulletin, signed: boolean): Expected | 'error' {
  if (b.zone.length > LIMITS.zonePoints || b.places.length > LIMITS.places || b.messages.length > LIMITS.messages) return 'error';
  if (!isInt(b.issuerId, 0, 0xffff) || !isInt(b.serial, 0, 0xffff) || !isInt(b.hazard, 0, 0xff) || !isInt(b.severity, 0, 3)) return 'error';
  if (!Number.isFinite(b.issuedAt) || b.issuedAt < EPOCH_MS) return 'error';
  const issuedMin = minutesOf(b.issuedAt);
  if (issuedMin > 0xffffffff) return 'error';
  const valid = Math.round(b.validMinutes);
  if (!Number.isFinite(b.validMinutes) || valid < 1 || valid > 0xffff) return 'error';
  for (const [lat, lon] of [...b.zone, ...b.places.map((p) => [p.lat, p.lon] as LatLon)]) {
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return 'error';
  }
  for (const p of b.places) {
    if (!isInt(p.type, 0, 15)) return 'error';
    if (p.label !== undefined && !isWellFormed(p.label)) return 'error';
  }

  // Offsets from the rounded origin must fit in an i16.
  const anchors: LatLon[] = b.zone.length ? b.zone : b.places.map((p) => [p.lat, p.lon] as LatLon);
  const origin = anchors.length ? centroid(anchors) : ([0, 0] as LatLon);
  const o: LatLon = [Math.round(origin[0] * 1e5) / 1e5, Math.round(origin[1] * 1e5) / 1e5];
  for (const [lat, lon] of [...b.zone, ...b.places.map((p) => [p.lat, p.lon] as LatLon)]) {
    let d = lon - o[1];
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    if (Math.abs(Math.round((lat - o[0]) * 1e4)) > 0x7fff || Math.abs(Math.round(d * 1e4)) > 0x7fff) return 'error';
  }

  let size = 21 + 1 + 4 * b.zone.length + 1 + 1 + 2 + (signed ? SIGNATURE_BYTES : 0);
  const places = b.places.map((p) => {
    const label = cutUtf8(p.label ?? '', LIMITS.labelBytes);
    size += 6 + utf8Len(label);
    return { ...p, label: label || undefined };
  });

  const messages: Message[] = [];
  for (const m of b.messages) {
    if (!isInt(m.code, 0, 0x3fff)) return 'error';
    const kind = paramKind(m);
    size += 2;
    if (kind === 'none') messages.push({ code: m.code, kind });
    else if (kind === 'time') {
      const rel = minutesOf(Number(m.param ?? b.issuedAt)) - issuedMin;
      if (!Number.isFinite(rel) || rel > 0xffff) return 'error';
      size += 2;
      messages.push({ code: m.code, kind, param: EPOCH_MS + (issuedMin + Math.max(0, rel)) * 60000 });
    } else if (kind === 'number') {
      const n = Math.round(Number(m.param ?? 0));
      if (!Number.isFinite(n) || n < 0 || n > 0xffff) return 'error';
      size += 2;
      messages.push({ code: m.code, kind, param: n === 0 ? 0 : n });
    } else {
      const text = String(m.param ?? '');
      if (!isWellFormed(text)) return 'error';
      const cut = cutUtf8(text, LIMITS.textParamBytes);
      size += 1 + utf8Len(cut);
      messages.push({ code: m.code, kind, param: cut });
    }
  }

  let nextBroadcastAt: number | undefined;
  if (b.nextBroadcastAt !== undefined) {
    const rel = minutesOf(b.nextBroadcastAt) - issuedMin;
    if (!Number.isFinite(rel) || rel < 0 || rel > 0xffff) return 'error';
    size += 2;
    nextBroadcastAt = EPOCH_MS + (issuedMin + rel) * 60000;
  }
  if (size > MAX_BULLETIN_BYTES) return 'error';

  return {
    size,
    bulletin: {
      ...b,
      issuedAt: EPOCH_MS + issuedMin * 60000,
      validMinutes: valid,
      places,
      messages,
      ...(nextBroadcastAt !== undefined ? { nextBroadcastAt } : {}),
    },
  };
}

/** Largest error allowed for a coordinate: half a 1e-4° step, plus 6-decimal rounding and float noise. */
export const COORD_TOLERANCE = 5e-5 + 2e-6;

export function sameLat(a: number, b: number): boolean {
  return Math.abs(a - b) <= COORD_TOLERANCE;
}
export function sameLon(a: number, b: number): boolean {
  return Math.abs(wrapLon(a - b)) <= COORD_TOLERANCE;
}

/** Return a description of the first difference between what the decoder returned and what the oracle expected, or `null`. */
export function diffBulletin(got: Bulletin, want: Bulletin): string | null {
  const eq = (name: string, a: unknown, b: unknown) => (Object.is(a, b) || a === b ? null : `${name}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  for (const k of ['issuerId', 'serial', 'issuedAt', 'validMinutes', 'hazard', 'severity', 'drill', 'nextBroadcastAt'] as const) {
    const d = eq(k, got[k], want[k]);
    if (d) return d;
  }
  if (got.zone.length !== want.zone.length) return `zone length ${got.zone.length} != ${want.zone.length}`;
  for (let i = 0; i < got.zone.length; i++) {
    const [g, w] = [got.zone[i], want.zone[i]];
    if (!sameLat(g[0], w[0]) || !sameLon(g[1], w[1])) return `zone[${i}]: got ${g}, want ${w}`;
    if (Math.abs(g[0]) > 90 || Math.abs(g[1]) > 180) return `zone[${i}] out of range: ${g}`;
  }
  if (got.places.length !== want.places.length) return `places length ${got.places.length} != ${want.places.length}`;
  for (let i = 0; i < got.places.length; i++) {
    const [g, w] = [got.places[i], want.places[i]];
    if (!sameLat(g.lat, w.lat) || !sameLon(g.lon, w.lon)) return `place[${i}] position: got ${g.lat},${g.lon}, want ${w.lat},${w.lon}`;
    if (Math.abs(g.lat) > 90 || Math.abs(g.lon) > 180) return `place[${i}] out of range: ${g.lat},${g.lon}`;
    for (const k of ['type', 'open', 'pets', 'accessible', 'power', 'label'] as const) {
      const d = eq(`place[${i}].${k}`, g[k], w[k]);
      if (d) return d;
    }
  }
  if (got.messages.length !== want.messages.length) return `messages length ${got.messages.length} != ${want.messages.length}`;
  for (let i = 0; i < got.messages.length; i++) {
    for (const k of ['code', 'kind', 'param'] as const) {
      const d = eq(`message[${i}].${k}`, got.messages[i][k], want.messages[i][k]);
      if (d) return d;
    }
  }
  return null;
}

// ---------------------------------------------------------------- bytes

/** Random bytes, from empty to larger than any bulletin. */
export const rawBytes: fc.Arbitrary<Uint8Array> = fc.oneof(
  { weight: 4, arbitrary: fc.uint8Array({ maxLength: 300 }) },
  { weight: 1, arbitrary: fc.uint8Array({ minLength: 300, maxLength: 1000 }) },
  // Starts like a real bulletin: version 1 and a plausible flags byte.
  { weight: 3, arbitrary: fc.tuple(fc.constantFrom(0, 1, 2, 3, 4, 7, 0x17, 0x37), fc.uint8Array({ maxLength: 400 })).map(([flags, rest]) => Uint8Array.from([1, flags, ...rest])) },
);

/** Pick positions and new values, in the style of a corruption or a forgery. */
export const mutations: fc.Arbitrary<{ at: number; value: number }[]> = fc.array(fc.record({ at: fc.nat(2000), value: fc.integer({ min: 0, max: 255 }) }), { minLength: 1, maxLength: 6 });
