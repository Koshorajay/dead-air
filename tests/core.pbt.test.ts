// Property-based tests for the DEAD AIR core. See .kiro/specs/core-verification.
// Part C of requirements.md lists the properties; the comment on each test names the item.
//
// Set FC_RUNS=20 to run 20x more cases, FC_SEED=<n> to replay a failing run.

import fc from 'fast-check';
import * as ed from '@noble/ed25519';
import { describe, expect, it } from 'vitest';
import { BulletinError, MAX_BULLETIN_BYTES, decodeBulletin, encodeBulletin, encodeSignedPart, type Bulletin } from '../src/shared/bulletin';
import { DecodeError, bytesEqual, concatBytes, toHex } from '../src/shared/bytes';
import { crc16 } from '../src/shared/crc';
import { Reassembler, parseFrame, splitIntoFrames, MAX_FRAMES } from '../src/shared/frames';
import { bearing, centroid, destination, distance, distanceToPolygon, pointInPolygon, wrapLon, type LatLon } from '../src/shared/geo';
import { DEMO_ISSUER, DEMO_SECRET_KEY_HEX, checkSeal, signBytes, type Issuer } from '../src/shared/seal';
import { demoBulletin } from '../src/shared/scenario';
import { bulletinArb, centerArb, diffBulletin, mutations, nearbyPoints, oracle, rawBytes, runs } from './core-arb';

const SIG = new Uint8Array(64);
const EMPTY_BULLETIN: Bulletin = { issuerId: 0, serial: 0, issuedAt: Date.UTC(2026, 0, 1), validMinutes: 60, hazard: 0, severity: 0, drill: false, zone: [], places: [], messages: [] };

/** Run `fn`, fail if it takes long enough to count as a hang. */
function timed<T>(fn: () => T, ms = 250): T {
  const t = performance.now();
  const out = fn();
  const took = performance.now() - t;
  if (took > ms) throw new Error(`took ${took.toFixed(0)} ms`);
  return out;
}

/** 'value' if fn returned, 'DecodeError' if it threw that, anything else is rethrown. */
function valueOrDecodeError(fn: () => unknown): 'value' | 'DecodeError' {
  try {
    timed(fn);
    return 'value';
  } catch (e) {
    if (e instanceof DecodeError) return 'DecodeError';
    throw e;
  }
}

// ------------------------------------------------------------------ C1, C2: the codec

describe('bulletin codec (C1, C2)', () => {
  it('round-trips within tolerance or throws BulletinError, exactly as the reference model says', () => {
    fc.assert(
      fc.property(bulletinArb({ wild: true }), fc.boolean(), (b, signed) => {
        const want = oracle(b, signed);
        let bytes: Uint8Array;
        try {
          bytes = encodeBulletin(b, signed ? SIG : undefined);
        } catch (e) {
          expect(e, `threw ${(e as Error).name}: ${(e as Error).message}`).toBeInstanceOf(BulletinError);
          expect(want, 'encoder rejected something the model accepts').toBe('error');
          return;
        }
        if (want === 'error') throw new Error(`encoder accepted something the model rejects (${bytes.length} bytes)`);
        expect(bytes.length).toBe(want.size);
        const decoded = decodeBulletin(bytes);
        expect(decoded.signed).toBe(signed);
        expect(decoded.size).toBe(bytes.length);
        expect(diffBulletin(decoded.bulletin, want.bulletin)).toBeNull();
      }),
      runs(400),
    );
  });

  it('does the same for strings that may hold lone surrogates', () => {
    fc.assert(
      fc.property(bulletinArb({ anyStrings: true }), (b) => {
        const want = oracle(b, false);
        let bytes: Uint8Array;
        try {
          bytes = encodeBulletin(b);
        } catch (e) {
          expect(e, `threw ${(e as Error).name}`).toBeInstanceOf(BulletinError);
          expect(want).toBe('error');
          return;
        }
        if (want === 'error') throw new Error('encoder accepted something the model rejects');
        expect(diffBulletin(decodeBulletin(bytes).bulletin, want.bulletin)).toBeNull();
      }),
      runs(300),
    );
  });

  it('rejects, with BulletinError, every bulletin that could not be broadcast; the largest legal one fits 16 frames (B1.3)', () => {
    fc.assert(
      fc.property(bulletinArb({ heavy: true }), fc.boolean(), (b, signed) => {
        const want = oracle(b, signed);
        let bytes: Uint8Array | undefined;
        try {
          bytes = encodeBulletin(b, signed ? SIG : undefined);
        } catch (e) {
          expect(e, `threw ${(e as Error).name}: ${(e as Error).message}`).toBeInstanceOf(BulletinError);
        }
        expect(bytes !== undefined).toBe(want !== 'error');
        if (bytes) {
          expect(bytes.length).toBeLessThanOrEqual(MAX_BULLETIN_BYTES);
          expect(() => splitIntoFrames(bytes)).not.toThrow();
        }
      }),
      runs(300),
    );
  });

  it('NaN, Infinity and extreme numbers in any numeric field give BulletinError and nothing else (B1.1)', () => {
    const junk = fc.constantFrom(NaN, Infinity, -Infinity, -0, 1e308, -1e308, 0.5, -1, 2 ** 53, 2 ** 32, 2 ** 31, 2 ** 16, 255.5, 91, -91, 181, -181);
    const field = fc.constantFrom('issuerId', 'serial', 'issuedAt', 'validMinutes', 'hazard', 'severity', 'zoneLat', 'zoneLon', 'placeType', 'placeLat', 'placeLon', 'code', 'timeParam', 'numberParam', 'unknownCode', 'nextBroadcastAt');
    fc.assert(
      fc.property(field, junk, (f, v) => {
        const b: Bulletin = {
          ...EMPTY_BULLETIN,
          zone: [[10, 10], [10, 11], [11, 11]],
          places: [{ type: 1, lat: 10.5, lon: 10.5, open: true, pets: false, accessible: false, power: false, label: 'a' }],
          messages: [{ code: 2, param: EMPTY_BULLETIN.issuedAt }, { code: 100, kind: 'number', param: 5 }],
        };
        const set: Record<string, () => void> = {
          issuerId: () => (b.issuerId = v),
          serial: () => (b.serial = v),
          issuedAt: () => (b.issuedAt = v),
          validMinutes: () => (b.validMinutes = v),
          hazard: () => (b.hazard = v),
          severity: () => (b.severity = v as never),
          zoneLat: () => (b.zone[0] = [v, 10]),
          zoneLon: () => (b.zone[0] = [10, v]),
          placeType: () => (b.places[0].type = v),
          placeLat: () => (b.places[0].lat = v),
          placeLon: () => (b.places[0].lon = v),
          code: () => (b.messages[0].code = v),
          timeParam: () => (b.messages[0].param = v),
          numberParam: () => (b.messages[1].param = v),
          unknownCode: () => (b.messages[1].code = v),
          nextBroadcastAt: () => (b.nextBroadcastAt = v),
        };
        set[f]();
        try {
          const bytes = encodeBulletin(b);
          // Whatever it accepted must decode and must not be silently different in a checked field.
          const d = decodeBulletin(bytes).bulletin;
          expect(d.issuerId === b.issuerId, 'issuerId').toBe(true);
          expect(d.serial === b.serial, 'serial').toBe(true);
          expect(d.hazard === b.hazard, 'hazard').toBe(true);
          expect(d.severity === b.severity, 'severity').toBe(true);
        } catch (e) {
          expect(e, `${f}=${v}: ${(e as Error).name}: ${(e as Error).message}`).toBeInstanceOf(BulletinError);
        }
      }),
      runs(1500),
    );
  });

  it('cuts very long text in time that grows with its length, not with its square (B2.3)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 60000 }), fc.constantFrom('x', 'é', '日', '🔥'), (n, ch) => {
        const text = ch.repeat(n);
        const b: Bulletin = { ...EMPTY_BULLETIN, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label: text }], messages: [{ code: 8, param: text }] };
        timed(() => encodeBulletin(b), 150);
      }),
      runs(40),
    );
  });

  it('rejects labels and text that are not valid UTF-8, even with a correct checksum (B2.2)', () => {
    fc.assert(
      fc.property(fc.constantFrom(0xff, 0xc0, 0x80, 0xed, 0xf8), fc.boolean(), (bad, inLabel) => {
        const b: Bulletin = { ...EMPTY_BULLETIN, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label: 'abc' }], messages: [{ code: 8, param: 'xyz' }] };
        const bytes = encodeBulletin(b).slice();
        const at = bytes.indexOf(inLabel ? 'a'.charCodeAt(0) : 'x'.charCodeAt(0), 21);
        bytes[at] = bad;
        const crc = crc16(bytes.subarray(0, bytes.length - 2));
        bytes[bytes.length - 2] = crc >>> 8;
        bytes[bytes.length - 1] = crc & 0xff;
        expect(valueOrDecodeError(() => decodeBulletin(bytes)), `byte 0x${bad.toString(16)}`).toBe('DecodeError');
      }),
      runs(50),
    );
  });

  it('accepts most narrow, in-range bulletins (the properties above are not vacuous)', () => {
    const sample = fc.sample(bulletinArb(), { numRuns: 300, seed: 7 });
    const ok = sample.filter((b) => oracle(b, true) !== 'error').length;
    expect(ok).toBeGreaterThan(sample.length * 0.5);
    const big = sample.filter((b) => b.zone.length > 12 && b.places.length > 6 && b.messages.length > 6).length;
    expect(big).toBeGreaterThan(5);
  });

  it('size and bytes are deterministic and do not depend on where on Earth the bulletin is', () => {
    fc.assert(
      fc.property(bulletinArb(), fc.double({ min: -360, max: 360, noNaN: true }), (b, dLon) => {
        const want = oracle(b, false);
        fc.pre(want !== 'error');
        const a = encodeBulletin(b);
        expect(toHex(encodeBulletin(b))).toBe(toHex(a));
        // Same shape moved along a parallel: the size must not change.
        const shift = ([lat, lon]: LatLon): LatLon => [lat, wrapLon(lon + dLon)];
        const moved: Bulletin = { ...b, zone: b.zone.map(shift), places: b.places.map((p) => ({ ...p, ...{ lat: shift([p.lat, p.lon])[0], lon: shift([p.lat, p.lon])[1] } })) };
        expect(encodeBulletin(moved).length).toBe(a.length);
      }),
      runs(200),
    );
  });

  it('every bulletin it encodes can be split into frames at the default size (B1.3)', () => {
    fc.assert(
      fc.property(bulletinArb({ wild: true }), fc.boolean(), (b, signed) => {
        let bytes: Uint8Array;
        try {
          bytes = encodeBulletin(b, signed ? SIG : undefined);
        } catch {
          return;
        }
        expect(bytes.length).toBeLessThanOrEqual(MAX_BULLETIN_BYTES);
        expect(() => splitIntoFrames(bytes)).not.toThrow();
      }),
      runs(300),
    );
  });
});

// ------------------------------------------------------------------ C3, C4, C5: frames

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const payloadArb = (frameBytes: number) =>
  fc.integer({ min: 1, max: MAX_FRAMES * (frameBytes - 4) }).chain((n) => fc.uint8Array({ minLength: n, maxLength: n }));

describe('frames (C3, C4, C5)', () => {
  it('splitIntoFrames and parseFrame agree for any frame size', () => {
    fc.assert(
      fc.property(fc.integer({ min: 5, max: 140 }).chain((fb) => fc.tuple(fc.constant(fb), payloadArb(fb))), ([fb, data]) => {
        const frames = splitIntoFrames(data, fb);
        const total = Math.ceil(data.length / (fb - 4));
        expect(frames.length).toBe(total);
        const tag = crc16(data);
        frames.forEach((f, i) => {
          expect(f.length).toBeLessThanOrEqual(fb);
          const p = parseFrame(f);
          expect(p && [p.tag, p.index, p.total]).toEqual([tag, i, total]);
        });
        expect(toHex(concatBytes(...frames.map((f) => f.subarray(4))))).toBe(toHex(data));
      }),
      runs(300),
    );
  });

  it('rejects bad frame sizes and oversize input with RangeError, never returns nothing (B1.4)', () => {
    fc.assert(
      fc.property(fc.oneof(fc.double(), fc.integer({ min: -5, max: 200 })), fc.uint8Array({ minLength: 1, maxLength: 900 }), (fb, data) => {
        let frames: Uint8Array[];
        try {
          frames = splitIntoFrames(data, fb);
        } catch (e) {
          expect(e).toBeInstanceOf(RangeError);
          return;
        }
        expect(Number.isInteger(fb)).toBe(true);
        expect(frames.length).toBeGreaterThan(0);
        expect(toHex(concatBytes(...frames.map((f) => f.subarray(4))))).toBe(toHex(data));
      }),
      runs(400),
    );
  });

  it('reassembles to the exact bytes in any order with any duplicates, and stays incomplete until the last frame (C3)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5, max: 140 }).chain((fb) => payloadArb(fb).map((d) => [fb, d] as const)),
        fc.nat(),
        ([fb, data], seedForOrder) => {
          const frames = splitIntoFrames(data, fb);
          const total = frames.length;
          // A deterministic pseudo-random order from the seed keeps this property fast and shrinkable.
          const rng = (n: number) => (seedForOrder = (seedForOrder * 1103515245 + 12345) & 0x7fffffff) % n;
          const order = [...range(total), ...Array.from({ length: rng(2 * total + 1) }, () => rng(total))];
          for (let i = order.length - 1; i > 0; i--) {
            const j = rng(i + 1);
            [order[i], order[j]] = [order[j], order[i]];
          }
          const r = new Reassembler();
          const seen = new Set<number>();
          let result: Uint8Array | undefined;
          for (const idx of order) {
            const p = r.push(frames[idx], 1000);
            seen.add(idx);
            expect(p).not.toBeNull();
            expect(p!.count).toBe(seen.size);
            if (seen.size < total) expect(p!.complete).toBeUndefined();
            else result = p!.complete ?? result;
          }
          expect(result && toHex(result)).toBe(toHex(data));
        },
      ),
      runs(400),
    );
  });

  it('stays incomplete while any one frame is missing, however often the others repeat (C3)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: MAX_FRAMES }).chain((total) => fc.tuple(fc.constant(total), fc.nat({ max: total - 1 }), fc.uint8Array({ minLength: (total - 1) * 48 + 1, maxLength: total * 48 }), fc.nat({ max: 5 }))),
        ([total, missing, data, repeats]) => {
          const frames = splitIntoFrames(data);
          expect(frames.length).toBe(total);
          const r = new Reassembler();
          for (let rep = 0; rep <= repeats; rep++) {
            for (const i of range(total).filter((i) => i !== missing)) expect(r.push(frames[i])?.complete).toBeUndefined();
          }
          expect(toHex(r.push(frames[missing])!.complete!)).toBe(toHex(data));
        },
      ),
      runs(200),
    );
  });

  it('two bulletins with different tags never mix, in any interleaving (C4)', () => {
    const pair = fc.tuple(fc.uint8Array({ minLength: 1, maxLength: 400 }), fc.uint8Array({ minLength: 1, maxLength: 400 })).filter(([a, b]) => crc16(a) !== crc16(b));
    fc.assert(
      fc.property(
        pair.chain(([a, b]) => {
          const fa = splitIntoFrames(a);
          const fb = splitIntoFrames(b);
          const all = [...fa.map((f) => ({ f, who: 'a' as const })), ...fb.map((f) => ({ f, who: 'b' as const }))];
          return fc.tuple(fc.constant([a, b] as const), fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length }));
        }),
        ([[a, b], seq]) => {
          const r = new Reassembler();
          const done: Record<string, Uint8Array | undefined> = {};
          for (const { f, who } of seq) {
            const p = r.push(f);
            if (p?.complete) {
              // The completed bytes must be the bulletin the frame came from.
              expect(toHex(p.complete)).toBe(toHex(who === 'a' ? a : b));
              done[who] = p.complete;
            }
          }
          expect(done.a && toHex(done.a)).toBe(toHex(a));
          expect(done.b && toHex(done.b)).toBe(toHex(b));
        },
      ),
      runs(300),
    );
  });

  it('two real UNSIGNED bulletins (same tag) both reassemble when interleaved frame by frame (B4.5)', () => {
    fc.assert(
      fc.property(bulletinArb(), bulletinArb(), (x, y) => {
        fc.pre(oracle(x, false) !== 'error' && oracle(y, false) !== 'error');
        const a = encodeBulletin(x);
        const b = encodeBulletin(y);
        fc.pre(!bytesEqual(a, b));
        const fa = splitIntoFrames(a);
        const fb = splitIntoFrames(b);
        const r = new Reassembler();
        const got: Uint8Array[] = [];
        for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
          for (const f of [fa[i], fb[i]]) {
            const c = f && r.push(f)?.complete;
            if (c) got.push(c);
          }
        }
        expect(got.map(toHex)).toContain(toHex(a));
        expect(got.map(toHex)).toContain(toHex(b));
        for (const g of got) expect([toHex(a), toHex(b)]).toContain(toHex(g));
      }),
      runs(200),
    );
  });

  it('a corrupted frame is never accepted; the repeat of the good frame then completes the exact bytes (B4.5)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_FRAMES }).chain((total) => fc.tuple(fc.constant(total), fc.uint8Array({ minLength: (total - 1) * 48 + 1, maxLength: total * 48 }), fc.nat({ max: total - 1 }), fc.nat(), fc.integer({ min: 1, max: 255 }))),
        ([total, data, bad, at, xor]) => {
          const frames = splitIntoFrames(data);
          expect(frames.length).toBe(total);
          const corrupt = frames[bad].slice();
          const pos = 4 + (at % (corrupt.length - 4));
          corrupt[pos] ^= xor;
          const r = new Reassembler();
          for (let i = 0; i < total; i++) {
            const p = r.push(i === bad ? corrupt : frames[i]);
            expect(p?.complete, `frame ${i} with a corrupted frame ${bad}`).toBeUndefined();
          }
          expect(toHex(r.push(frames[bad])!.complete!)).toBe(toHex(data));
        },
      ),
      runs(300),
    );
  });

  it('parseFrame and push return a value and never throw or stall on any bytes (C5)', () => {
    fc.assert(
      fc.property(rawBytes, (raw) => {
        timed(() => parseFrame(raw));
        timed(() => new Reassembler().push(raw));
      }),
      runs(1000),
    );
  });

  it('holds a bounded number of partial sets under a flood of random frames (B4.1)', () => {
    const frame = fc
      .tuple(fc.nat({ max: 0xffff }), fc.integer({ min: 1, max: 16 }), fc.nat({ max: 15 }), fc.uint8Array({ minLength: 1, maxLength: 140 }))
      .map(([tag, total, i, data]) => Uint8Array.from([0xda, tag >> 8, tag & 0xff, ((i % total) << 4) | (total - 1), ...data]));
    fc.assert(
      fc.property(fc.array(frame, { minLength: 1, maxLength: 400 }), (frames) => {
        const r = new Reassembler();
        frames.forEach((f, i) => {
          r.push(f, i);
          expect(r.pending).toBeLessThanOrEqual(32);
        });
      }),
      runs(100),
    );
  });
});

// ------------------------------------------------------------------ C5: decoder fuzz

/** A valid encoded bulletin with hostile edits. If `refix`, the CRC is recomputed so the edit reaches the parser. */
const hostileBulletin = fc
  .tuple(bulletinArb(), fc.boolean(), mutations, fc.boolean(), fc.option(fc.nat(2000), { nil: undefined }))
  .map(([b, signed, muts, refix, cut]) => {
    if (oracle(b, signed) === 'error') return null;
    const bytes = encodeBulletin(b, signed ? SIG : undefined).slice();
    const bodyEnd = bytes.length - 2 - (signed ? 64 : 0);
    for (const m of muts) bytes[m.at % bodyEnd] = m.value;
    if (refix) {
      const crc = crc16(bytes.subarray(0, bodyEnd));
      bytes[bodyEnd] = crc >>> 8;
      bytes[bodyEnd + 1] = crc & 0xff;
    }
    return cut === undefined ? bytes : bytes.slice(0, cut % (bytes.length + 1));
  })
  .filter((x) => x !== null)
  .map((x) => x as Uint8Array);

function expectValid(b: Bulletin) {
  for (const [lat, lon] of [...b.zone, ...b.places.map((p) => [p.lat, p.lon] as LatLon)]) {
    expect(Math.abs(lat), `latitude ${lat}`).toBeLessThanOrEqual(90);
    expect(Math.abs(lon), `longitude ${lon}`).toBeLessThanOrEqual(180);
  }
}

describe('decoder on hostile bytes (C5, B2.2, B3)', () => {
  it('returns a value or throws DecodeError for random bytes', () => {
    fc.assert(fc.property(rawBytes, (raw) => void valueOrDecodeError(() => decodeBulletin(raw))), runs(2000));
  });

  it('returns a value or throws DecodeError for edited, re-checksummed and truncated bulletins; accepted ones have valid coordinates', () => {
    fc.assert(
      fc.property(hostileBulletin, (bytes) => {
        let decoded: ReturnType<typeof decodeBulletin> | undefined;
        valueOrDecodeError(() => (decoded = decodeBulletin(bytes)));
        if (decoded) expectValid(decoded.bulletin);
      }),
      runs(1500),
    );
  });

  it('rejects a body whose origin is outside the Earth, even with a correct checksum (B3.2)', () => {
    fc.assert(
      fc.property(fc.integer({ min: -0x80000000, max: 0x7fffffff }), fc.integer({ min: -0x80000000, max: 0x7fffffff }), (lat, lon) => {
        const base = demoBulletin([35.5951, -82.5515], Date.UTC(2026, 11, 4, 14, 7));
        const bytes = encodeBulletin(base).slice();
        const view = new DataView(bytes.buffer);
        view.setInt32(13, lat);
        view.setInt32(17, lon);
        const crc = crc16(bytes.subarray(0, bytes.length - 2));
        view.setUint16(bytes.length - 2, crc);
        const outcome = valueOrDecodeError(() => expectValid(decodeBulletin(bytes).bulletin));
        if (Math.abs(lat) > 9_000_000 || Math.abs(lon) > 18_000_000) expect(outcome).toBe('DecodeError');
      }),
      runs(400),
    );
  });
});

// ------------------------------------------------------------------ C6, C7: the seal

const signedArb = bulletinArb().map((b) => ({ ...b, issuerId: DEMO_ISSUER.id })).filter((b) => oracle(b, true) !== 'error');

async function seal(b: Bulletin, secretHex = DEMO_SECRET_KEY_HEX): Promise<Uint8Array> {
  return encodeBulletin(b, await signBytes(encodeSignedPart(b, true), secretHex));
}

describe('seal (C6, C7)', () => {
  it('a correctly signed bulletin is sealed', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, async (b) => {
        const status = await checkSeal(decodeBulletin(await seal(b)));
        expect(status.state).toBe('sealed');
      }),
      runs(60),
    );
  });

  it('flipping any single bit of a sealed bulletin never gives sealed', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, fc.array(fc.nat(), { minLength: 8, maxLength: 8 }), async (b, picks) => {
        const bytes = await seal(b);
        for (const pick of picks) {
          const bit = pick % (bytes.length * 8);
          const flipped = bytes.slice();
          flipped[bit >> 3] ^= 1 << (bit & 7);
          let decoded;
          try {
            decoded = decodeBulletin(flipped);
          } catch (e) {
            expect(e, `bit ${bit}`).toBeInstanceOf(DecodeError);
            continue;
          }
          const status = await checkSeal(decoded);
          expect(status.state, `bit ${bit} of ${bytes.length * 8}`).not.toBe('sealed');
        }
      }),
      runs(60),
    );
  });

  it('flipping every single bit of one sealed bulletin never gives sealed (exhaustive)', async () => {
    const bytes = await seal(demoBulletin([35.5951, -82.5515], Date.UTC(2026, 11, 4, 14, 7)));
    expect((await checkSeal(decodeBulletin(bytes))).state).toBe('sealed');
    let rejectedByDecoder = 0;
    for (let bit = 0; bit < bytes.length * 8; bit++) {
      const flipped = bytes.slice();
      flipped[bit >> 3] ^= 1 << (bit & 7);
      try {
        expect((await checkSeal(decodeBulletin(flipped))).state, `bit ${bit}`).not.toBe('sealed');
      } catch (e) {
        expect(e).toBeInstanceOf(DecodeError);
        rejectedByDecoder++;
      }
    }
    // Every flip in the body or CRC is caught by the CRC; every flip in the signature by Ed25519.
    expect(rejectedByDecoder).toBe((bytes.length - 64) * 8);
  });

  it('a bulletin signed with any other key is broken (bad-signature)', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, fc.uint8Array({ minLength: 32, maxLength: 32 }), async (b, key) => {
        const hex = toHex(key);
        fc.pre(hex !== DEMO_SECRET_KEY_HEX);
        const status = await checkSeal(decodeBulletin(await seal(b, hex)));
        expect(status).toEqual({ state: 'broken', reason: 'bad-signature' });
      }),
      runs(60),
    );
  });

  it('a signature from the right key over a different bulletin is broken', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, signedArb, async (a, b) => {
        const bytesA = encodeSignedPart(a, true);
        const bytesB = encodeSignedPart(b, true);
        fc.pre(!bytesEqual(bytesA, bytesB));
        const sigOfA = await signBytes(bytesA, DEMO_SECRET_KEY_HEX);
        const status = await checkSeal(decodeBulletin(encodeBulletin(b, sigOfA)));
        expect(status.state).toBe('broken');
      }),
      runs(40),
    );
  });

  it('random 64-byte signatures are broken', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, fc.uint8Array({ minLength: 64, maxLength: 64 }), async (b, sig) => {
        const status = await checkSeal(decodeBulletin(encodeBulletin(b, sig)));
        expect(status.state).toBe('broken');
      }),
      runs(60),
    );
  });

  it('an untrusted issuer id is broken (unknown-issuer) even with a valid signature; a trusted id with a different public key is broken', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, fc.integer({ min: 0, max: 0xffff }).filter((n) => n !== DEMO_ISSUER.id), fc.uint8Array({ minLength: 32, maxLength: 32 }), async (b, otherId, key) => {
        const forgedId = { ...b, issuerId: otherId };
        expect(await checkSeal(decodeBulletin(await seal(forgedId)))).toEqual({ state: 'broken', reason: 'unknown-issuer' });
        const wrongKeyIssuer: Issuer = { ...DEMO_ISSUER, publicKeyHex: toHex(await ed.getPublicKeyAsync(key)) };
        fc.pre(wrongKeyIssuer.publicKeyHex !== DEMO_ISSUER.publicKeyHex);
        expect((await checkSeal(decodeBulletin(await seal(b)), [wrongKeyIssuer])).state).toBe('broken');
      }),
      runs(40),
    );
  });

  it('removing the signature and fixing the CRC gives unsigned, never sealed', async () => {
    await fc.assert(
      fc.asyncProperty(signedArb, async (b) => {
        expect((await checkSeal(decodeBulletin(encodeBulletin(b)))).state).toBe('unsigned');
      }),
      runs(40),
    );
  });
});

// ------------------------------------------------------------------ C8: geo

const polygonCenter: fc.Arbitrary<LatLon> = fc.tuple(fc.double({ min: -80, max: 80, noNaN: true }), fc.oneof(fc.double({ min: -180, max: 180, noNaN: true }), fc.double({ min: 179, max: 180, noNaN: true }), fc.double({ min: -180, max: -179, noNaN: true })));

/** A polygon (3 or more points, possibly degenerate) and a point that is random, a vertex, or on an edge. */
const polygonCase = polygonCenter.chain((c) =>
  nearbyPoints(c, 1.5, 3, 12).chain((poly) =>
    fc.tuple(
      fc.constant(poly),
      fc.oneof(
        nearbyPoints(c, 2, 1, 1).map(([p]) => p),
        fc.nat().map((i) => poly[i % poly.length]),
        fc.tuple(fc.nat(), fc.constantFrom(0.5, 0.25, 0.75)).map(([i, t]): LatLon => {
          const a = poly[i % poly.length];
          const b = poly[(i + 1) % poly.length];
          const dLon = wrapLon(b[1] - a[1]);
          return [a[0] + (b[0] - a[0]) * t, wrapLon(a[1] + dLon * t)];
        }),
      ),
    ),
  ),
);

describe('geo (C8, B5)', () => {
  it('pointInPolygon agrees with distanceToPolygon === 0', () => {
    fc.assert(fc.property(polygonCase, ([poly, p]) => {
        expect(pointInPolygon(p, poly)).toBe(distanceToPolygon(p, poly) === 0);
      }), runs(1500));
  });

  it('agrees for polygons of one or two points as well', () => {
    fc.assert(
      fc.property(polygonCenter.chain((c) => fc.tuple(nearbyPoints(c, 1, 1, 2), nearbyPoints(c, 1, 1, 1))), fc.boolean(), ([poly, [p]], onVertex) => {
        const q = onVertex ? poly[0] : p;
        expect(pointInPolygon(q, poly)).toBe(distanceToPolygon(q, poly) === 0);
      }),
      runs(500),
    );
  });

  it('gives the same answer wherever the polygon sits relative to ±180° (inside test and distance)', () => {
    fc.assert(
      fc.property(polygonCase, fc.double({ min: -360, max: 360, noNaN: true }), ([poly, p], dLon) => {
        const shift = ([lat, lon]: LatLon): LatLon => [lat, wrapLon(lon + dLon)];
        const [poly2, p2] = [poly.map(shift), shift(p)];
        const d1 = distanceToPolygon(p, poly);
        const d2 = distanceToPolygon(p2, poly2);
        expect(Math.abs(d1 - d2), `distance ${d1} vs ${d2}`).toBeLessThan(1);
        // The inside decision can only differ when the point is within a metre of the edge.
        if (Math.min(d1, d2) === 0 || pointInPolygon(p, poly) !== pointInPolygon(p2, poly2)) {
          expect(Math.abs(d1 - d2)).toBeLessThan(1);
        }
        if (d1 > 1 && d2 > 1) expect(pointInPolygon(p2, poly2)).toBe(pointInPolygon(p, poly));
      }),
      runs(1000),
    );
  });

  it('centroid handles the antimeridian: it stays inside the points\' window, and rotating the points rotates it', () => {
    fc.assert(
      fc.property(
        centerArb.chain((c) => fc.tuple(fc.constant(c), nearbyPoints(c, 40, 1, 30))),
        fc.double({ min: -360, max: 360, noNaN: true }),
        ([c, pts], dLon) => {
          const m = centroid(pts);
          expect(m[1]).toBeGreaterThanOrEqual(-180);
          expect(m[1]).toBeLessThan(180);
          expect(Math.abs(wrapLon(m[1] - c[1]))).toBeLessThanOrEqual(40 + 1e-9);
          const lats = pts.map((p) => p[0]);
          expect(m[0]).toBeGreaterThanOrEqual(Math.min(...lats) - 1e-9);
          expect(m[0]).toBeLessThanOrEqual(Math.max(...lats) + 1e-9);
          const rotated = centroid(pts.map(([lat, lon]): LatLon => [lat, wrapLon(lon + dLon)]));
          expect(Math.abs(wrapLon(rotated[1] - (m[1] + dLon)))).toBeLessThan(1e-9);
          expect(rotated[0]).toBeCloseTo(m[0], 9);
        },
      ),
      runs(500),
    );
  });

  it('bearing is always in [0, 360), including at the poles, at identical points and across ±180°', () => {
    const point = fc.tuple(fc.oneof(fc.double({ min: -90, max: 90, noNaN: true }), fc.constantFrom(90, -90, 0)), fc.oneof(fc.double({ min: -180, max: 180, noNaN: true }), fc.constantFrom(180, -180, 0)));
    fc.assert(
      fc.property(point, point, (a, b) => {
        for (const x of [bearing(a, b), bearing(a, a)]) {
          expect(Number.isFinite(x)).toBe(true);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(360);
        }
      }),
      runs(1500),
    );
  });

  it('destination, distance and bearing agree with each other away from the poles', () => {
    fc.assert(
      fc.property(fc.tuple(fc.double({ min: -80, max: 80, noNaN: true }), fc.double({ min: -180, max: 180, noNaN: true })), fc.double({ min: 0, max: 359.99, noNaN: true }), fc.double({ min: 1000, max: 200000, noNaN: true }), (a, theta, d) => {
        const b = destination(a, theta, d);
        expect(Math.abs(b[1])).toBeLessThanOrEqual(180);
        expect(Math.abs(distance(a, b) - d) / d).toBeLessThan(1e-6);
        const diff = Math.abs(wrapLon(bearing(a, b) - theta));
        expect(diff).toBeLessThan(0.01);
      }),
      runs(500),
    );
  });
});

// ------------------------------------------------------------------ C9: CRC

describe('crc16 (C9)', () => {
  it('matches the CRC-16/CCITT-FALSE check value', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29b1);
  });

  it('a message followed by its own CRC always has CRC 0 (so the tag of an unsigned bulletin is constant)', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 600 }), (data) => {
        const c = crc16(data);
        expect(crc16(concatBytes(data, Uint8Array.from([c >>> 8, c & 0xff])))).toBe(0);
      }),
      runs(500),
    );
  });

  it('any single bit flip changes the CRC', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 600 }), fc.nat(), (data, pick) => {
        const bit = pick % (data.length * 8);
        const flipped = data.slice();
        flipped[bit >> 3] ^= 1 << (bit & 7);
        expect(crc16(flipped)).not.toBe(crc16(data));
      }),
      runs(500),
    );
  });
});
