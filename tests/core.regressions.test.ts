// One named test per counterexample that a property in core.pbt.test.ts found.
// Each test keeps the exact (shrunk) input, so the bug cannot come back unnoticed even if the
// generators change. The F-numbers match "Findings" in .kiro/specs/core-verification/design.md.

import { describe, expect, it } from 'vitest';
import { BulletinError, EPOCH_MS, MAX_BULLETIN_BYTES, decodeBulletin, encodeBulletin, encodeSignedPart, type Bulletin } from '../src/shared/bulletin';
import { DecodeError } from '../src/shared/bytes';
import { crc16 } from '../src/shared/crc';
import { Reassembler, bulletinKey, splitIntoFrames } from '../src/shared/frames';
import { distanceToPolygon, pointInPolygon, type LatLon } from '../src/shared/geo';
import { demoBulletin } from '../src/shared/scenario';

const EMPTY: Bulletin = { issuerId: 0, serial: 0, issuedAt: EPOCH_MS, validMinutes: 1, hazard: 0, severity: 0, drill: false, zone: [], places: [], messages: [] };
const DEMO = demoBulletin([35.5951, -82.5515], Date.UTC(2026, 11, 4, 14, 7));

describe('regressions: encoder input is checked, never silently changed (F2)', () => {
  it('F2a: validMinutes 0 is rejected, not clamped to 1', () => {
    expect(() => encodeBulletin({ ...EMPTY, validMinutes: 0 })).toThrow(BulletinError);
  });

  it('F2b: a next broadcast 65535.5 minutes ahead is rejected, not clamped to 65535', () => {
    // Shrunk counterexample: nextBroadcastAt 1581768930000 with issuedAt 1577836800000.
    expect(() => encodeBulletin({ ...EMPTY, nextBroadcastAt: 1581768930000 })).toThrow(BulletinError);
  });
});

describe('regressions: field ranges and text (F1, F4)', () => {
  it('F2c: a number parameter of -1 is rejected, not clamped to 0', () => {
    // Shrunk counterexample: phrase code 100 (unknown), kind number, param -1.
    const b = { ...EMPTY, messages: [{ code: 100, kind: 'number' as const, param: -1 }] };
    expect(() => encodeBulletin(b)).toThrow(BulletinError);
  });

  it('F2d: a time parameter 65536 minutes after the issue time is rejected, not clamped to 65535', () => {
    // Shrunk counterexample: phrase 2 with param 1581769499995, issued at 1577837339995.
    const b = { ...EMPTY, issuedAt: 1577837339995, messages: [{ code: 2, param: 1581769499995 }] };
    expect(() => encodeBulletin(b)).toThrow(BulletinError);
  });

  it('F2e: a time parameter before the issue time is sent as the issue time (specified saturation, B1.2)', () => {
    const b = { ...EMPTY, issuedAt: EPOCH_MS + 600000, messages: [{ code: 2, param: EPOCH_MS + 60000 }] };
    expect(decodeBulletin(encodeBulletin(b)).bulletin.messages[0].param).toBe(EPOCH_MS + 600000);
  });

  it('F1a: severity 4 is rejected, not masked to 1', () => {
    // Shrunk counterexample: severity 4 encoded as 0b00 | (4 & 3) = 0.
    expect(() => encodeBulletin({ ...EMPTY, severity: 4 as never })).toThrow(BulletinError);
  });

  it('F1b: hazard 256 is a BulletinError, not a RangeError from the byte writer', () => {
    expect(() => encodeBulletin({ ...EMPTY, hazard: 256 })).toThrow(BulletinError);
  });

  it('F1c: an issue time beyond the 32-bit minute counter (year 9791) is a BulletinError', () => {
    // Shrunk counterexample: issuedAt 259275874530000 (4294967296 minutes after 2020).
    expect(() => encodeBulletin({ ...EMPTY, issuedAt: 259275874530000 })).toThrow(BulletinError);
  });

  it('F4a: a text parameter that starts with U+FEFF keeps it', () => {
    const b = { ...EMPTY, messages: [{ code: 8, param: '\uFEFFRoute 19' }] };
    expect(decodeBulletin(encodeBulletin(b)).bulletin.messages[0].param).toBe('\uFEFFRoute 19');
  });

  it('F4b: a place label that is only U+FEFF keeps it', () => {
    const b = { ...EMPTY, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label: '\uFEFF' }] };
    expect(decodeBulletin(encodeBulletin(b)).bulletin.places[0].label).toBe('\uFEFF');
  });
});

describe('regressions: size, text, UTF-8 (F3, F4, F11)', () => {
  /** Every list at its limit. 760 bytes unsigned, 824 signed. Label lengths in bytes are set per place to tune the size. */
  const full = (labelBytes: number[] = []): Bulletin => ({
    ...DEMO,
    zone: Array.from({ length: 24 }, (_, i) => [35.5 + i * 1e-3, -82.5] as LatLon),
    places: Array.from({ length: 12 }, (_, i) => ({ type: 1, lat: 35.5, lon: -82.5, open: true, pets: true, accessible: true, power: true, label: 'x'.repeat(labelBytes[i] ?? 20) })),
    messages: Array.from({ length: 12 }, () => ({ code: 8, param: 'é'.repeat(12) })),
    nextBroadcastAt: DEMO.issuedAt + 60000,
  });

  it('F3a: a signed bulletin with every list full (824 bytes) is a BulletinError, not a bulletin that cannot be sent', () => {
    expect(() => encodeBulletin(full(), new Uint8Array(64))).toThrow(BulletinError);
    // The Station signs encodeSignedPart(b, true) before it calls encodeBulletin, so that call must refuse too.
    expect(() => encodeSignedPart(full(), true)).toThrow(BulletinError);
    expect(() => encodeBulletin(full())).not.toThrow(); // 760 bytes unsigned
  });

  it('F3b: the limit is exactly 16 frames of 48 bytes: 768 bytes pass and 769 do not', () => {
    expect(MAX_BULLETIN_BYTES).toBe(768);
    const ok = encodeBulletin(full([0, 0, 4]), new Uint8Array(64));
    expect(ok.length).toBe(768);
    expect(splitIntoFrames(ok).length).toBe(16);
    expect(() => encodeBulletin(full([0, 0, 5]), new Uint8Array(64))).toThrow(BulletinError);
  });

  it('F11: cutting a 20000-character label takes milliseconds, not over a second', () => {
    const b = { ...EMPTY, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label: 'x'.repeat(20000) }] };
    const t = performance.now();
    const out = decodeBulletin(encodeBulletin(b)).bulletin.places[0].label;
    expect(performance.now() - t).toBeLessThan(100);
    expect(out).toBe('x'.repeat(20));
  });

  it('F11b: cutting never splits a character: 4-byte emoji cut at 20 bytes keeps 5, 3-byte kanji keeps 6', () => {
    const mk = (label: string) => decodeBulletin(encodeBulletin({ ...EMPTY, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label }] })).bulletin.places[0].label;
    expect(mk('🔥'.repeat(9))).toBe('🔥'.repeat(5));
    expect(mk('日'.repeat(9))).toBe('日'.repeat(6));
  });

  it('F12a: a label that is a lone surrogate (shrunk counterexample "\\udc00") is a BulletinError, not silently U+FFFD', () => {
    const b = { ...EMPTY, places: [{ type: 0, lat: 0, lon: 180, open: false, pets: false, accessible: false, power: false, label: '\udc00' }] };
    expect(() => encodeBulletin(b)).toThrow(BulletinError);
  });

  it('F12b: a text parameter with a lone high surrogate is a BulletinError; a surrogate pair is fine', () => {
    expect(() => encodeBulletin({ ...EMPTY, messages: [{ code: 8, param: 'a\ud800b' }] })).toThrow(BulletinError);
    expect(decodeBulletin(encodeBulletin({ ...EMPTY, messages: [{ code: 8, param: 'a🔥b' }] })).bulletin.messages[0].param).toBe('a🔥b');
  });

  it('F4c: a label with byte 0xFF (not UTF-8) and a correct checksum is a DecodeError, not "\uFFFD"', () => {
    const b = { ...EMPTY, places: [{ type: 1, lat: 0, lon: 0, open: true, pets: false, accessible: false, power: false, label: 'abc' }] };
    const bytes = encodeBulletin(b).slice();
    bytes[bytes.indexOf(0x61, 21)] = 0xff;
    const crc = crc16(bytes.subarray(0, bytes.length - 2));
    bytes[bytes.length - 2] = crc >>> 8;
    bytes[bytes.length - 1] = crc & 0xff;
    expect(() => decodeBulletin(bytes)).toThrow(DecodeError);
  });
});

describe('regressions: frames (F7, F8)', () => {
  it('F7b: re-issuing the same content with a new serial (same tail frames) still reassembles after the old one', () => {
    const base = { ...DEMO, places: DEMO.places };
    const a = encodeBulletin({ ...base, serial: 1 });
    const b = encodeBulletin({ ...base, serial: 2 });
    const [fa, fb] = [splitIntoFrames(a), splitIntoFrames(b)];
    // Frame 0 holds the serial and the last frame holds the CRC. The frames between them are byte-identical.
    const middle = (fs: Uint8Array[]) => fs.slice(1, -1).map((f) => Array.from(f).join());
    expect(fa.length).toBeGreaterThanOrEqual(3);
    expect(middle(fa)).toEqual(middle(fb));
    const r = new Reassembler();
    const hex = (u?: Uint8Array) => (u ? Array.from(u).join() : '');
    let got = '';
    for (const f of fa) got = hex(r.push(f)?.complete) || got;
    expect(got).toBe(hex(a));
    got = '';
    for (const f of fb) got = hex(r.push(f)?.complete) || got;
    expect(got).toBe(hex(b));
  });


  it('F7c: bulletinKey tells apart unsigned bulletins that share frame tag 0 (Ghostlight keys its state by it, not by the tag)', () => {
    const a = encodeBulletin({ ...DEMO, serial: 1 });
    const b = encodeBulletin({ ...DEMO, serial: 2 });
    expect(splitIntoFrames(a)[0][2]).toBe(0);
    expect(splitIntoFrames(b)[0][2]).toBe(0);
    expect(bulletinKey(a)).not.toBe(bulletinKey(b));
    expect(bulletinKey(a)).toBe(bulletinKey(a.slice()));
    expect(bulletinKey(new TextEncoder().encode('a'))).toBe(0xe40c292c); // FNV-1a test vector
  });

  it('F8a: a fractional frame size is a RangeError (4.0625 gave frames of an unspecified size)', () => {
    expect(() => splitIntoFrames(Uint8Array.from([0]), 4.0625)).toThrow(RangeError);
  });

  it('F8b: a NaN frame size is a RangeError (it returned an empty list, so nothing would be broadcast)', () => {
    expect(() => splitIntoFrames(Uint8Array.from([0]), NaN)).toThrow(RangeError);
  });

  it('F7: two unsigned bulletins of different frame counts, interleaved, both reassemble (they share tag 0x0000)', () => {
    // Shrunk counterexample: a 2-frame bulletin with a text parameter and a 1-frame empty one.
    const a = encodeBulletin({ ...EMPTY, validMinutes: 0.5 + 0.5, messages: [{ code: 8, param: '👨‍👩‍👧' }, { code: 100, kind: 'none' }] });
    const b = encodeBulletin(EMPTY);
    const [fa, fb] = [splitIntoFrames(a), splitIntoFrames(b)];
    expect(fa.length).not.toBe(fb.length);
    expect(crc16(a)).toBe(crc16(b));
    const r = new Reassembler();
    const done: Uint8Array[] = [];
    for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
      for (const f of [fa[i], fb[i]]) {
        const c = f && r.push(f)?.complete;
        if (c) done.push(c);
      }
    }
    expect(done.map((d) => Array.from(d).join())).toEqual(expect.arrayContaining([Array.from(a).join(), Array.from(b).join()]));
  });
});

describe('regressions: hostile decoder input (F5, F6)', () => {
  it('F5: a body whose latitude decodes to 257.77° is rejected', () => {
    // Shrunk counterexample from the "edited, re-checksummed" property.
    const bytes = Uint8Array.from([1, 1, 0, 6, 243, 36, 0, 0, 0, 21, 255, 255, 239, 1, 137, 84, 64, 1, 18, 160, 211, 0, 1, 0, 0, 0, 0, 0, 0, 0, 163, 203]);
    let decoded: ReturnType<typeof decodeBulletin> | undefined;
    try {
      decoded = decodeBulletin(bytes);
    } catch (e) {
      expect(e).toBeInstanceOf(DecodeError);
    }
    // The bad latitude (257.77216°) is in the one place of this body.
    for (const [lat, lon] of [...(decoded?.bulletin.zone ?? []), ...(decoded?.bulletin.places.map((p) => [p.lat, p.lon]) ?? [])]) {
      expect(Math.abs(lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(lon)).toBeLessThanOrEqual(180);
    }
  });

  it('F6: an origin longitude of 180.00001° with a correct checksum is a DecodeError', () => {
    const bytes = encodeBulletin(DEMO).slice();
    const view = new DataView(bytes.buffer);
    view.setInt32(13, 0);
    view.setInt32(17, 18000001);
    view.setUint16(bytes.length - 2, crc16(bytes.subarray(0, bytes.length - 2)));
    expect(() => decodeBulletin(bytes)).toThrow(DecodeError);
  });
});

describe('regressions: geo (F9, F10)', () => {
  it('F10a: a vertex of a degenerate polygon is inside (distance 0 means inside)', () => {
    const poly: LatLon[] = [[0, -179], [0, -179], [0, -179]];
    expect(distanceToPolygon([0, -179], poly)).toBe(0);
    expect(pointInPolygon([0, -179], poly)).toBe(true);
  });

  it('F10b: a one-point polygon contains only that point', () => {
    expect(distanceToPolygon([0, 0], [[0, 0]])).toBe(0);
    expect(pointInPolygon([0, 0], [[0, 0]])).toBe(true);
    expect(pointInPolygon([0, 0.001], [[0, 0]])).toBe(false);
  });

  it('F10c: a point on an edge and a vertex of a square are inside', () => {
    const sq: LatLon[] = [[0, 0], [0, 1], [1, 1], [1, 0]];
    expect(pointInPolygon([0, 0.5], sq)).toBe(true);
    expect(pointInPolygon([1, 1], sq)).toBe(true);
    expect(pointInPolygon([1.0001, 1], sq)).toBe(false);
  });

  it('F9a: a zone across ±180° contains a point at 180° and measures distance the short way', () => {
    const zone: LatLon[] = [[0, 179.9], [0, -179.9], [1, -179.9], [1, 179.9]];
    expect(pointInPolygon([0.5, 180], zone)).toBe(true);
    expect(pointInPolygon([0.5, 179.95], zone)).toBe(true);
    expect(pointInPolygon([0.5, -179.95], zone)).toBe(true);
    expect(pointInPolygon([0.5, 0], zone)).toBe(false);
    // 0.1° of longitude at the equator is 11.1 km, not 40000 km.
    expect(distanceToPolygon([0.5, 179.8], zone)).toBeLessThan(12000);
    expect(distanceToPolygon([0.5, 179.8], zone)).toBeGreaterThan(10000);
    expect(distanceToPolygon([0.5, -179.8], zone)).toBeLessThan(12000);
  });

  it('F9b: shrunk counterexample, a point at -180 and a polygon at 179.99999999999997 are neighbours', () => {
    const poly: LatLon[] = [[0, 179.99999999999997], [1e-9, 179.99999999999997], [0, 179.99999999999997]];
    expect(distanceToPolygon([0, -180], poly)).toBeLessThan(1);
  });
});
