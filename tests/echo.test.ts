import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DecodeError } from '../src/shared/bytes';
import {
  ECHO_MAGIC,
  classifyPayload,
  decodeEcho,
  encodeEcho,
  minutesSince,
  newEchoId,
  quantizeLocation,
  type EchoPacket,
} from '../src/shared/echo';
import { packetArb } from './echo-arb';
import { FRAME_MAGIC, parseFrame, splitIntoFrames } from '../src/shared/frames';

const expectedAfterRoundTrip = (p: EchoPacket): EchoPacket => ({
  ...p,
  location: p.location ? quantizeLocation(p.location.lat, p.location.lon) : null,
});

function decodeError(raw: Uint8Array): unknown {
  try {
    decodeEcho(raw);
    return null;
  } catch (err) {
    return err;
  }
}

describe('echo codec (properties)', () => {
  it('round-trips any packet, with location rounded to 0.001°', () => {
    fc.assert(
      fc.property(packetArb, (p) => {
        const bytes = encodeEcho(p);
        expect(bytes.length).toBe(p.location ? 15 : 10);
        expect(bytes[0]).toBe(ECHO_MAGIC);
        expect(decodeEcho(bytes)).toEqual(expectedAfterRoundTrip(p));
      }),
      { numRuns: 500 },
    );
  });

  it('rejects any single-byte corruption', () => {
    fc.assert(
      fc.property(packetArb, fc.nat(), fc.integer({ min: 1, max: 255 }), (p, at, delta) => {
        const bytes = encodeEcho(p);
        const bad = bytes.slice();
        const i = at % bad.length;
        bad[i] = (bad[i] + delta) & 0xff; // always a different byte
        expect(bad[i]).not.toBe(bytes[i]);
        expect(decodeError(bad)).toBeInstanceOf(DecodeError);
      }),
      { numRuns: 1000 },
    );
  });

  it('never throws anything but DecodeError on random bytes', () => {
    const tail = fc.uint8Array({ minLength: 0, maxLength: 40 });
    const arbitrary = fc.oneof(
      fc.uint8Array({ minLength: 0, maxLength: 300 }),
      // get past the magic check, and aim at the real lengths
      fc.tuple(fc.constantFrom(10, 15), tail).map(([n, t]) => Uint8Array.from([ECHO_MAGIC, 0x10 | (n === 15 ? 1 : 0), ...t].slice(0, n))),
      tail.map((t) => Uint8Array.from([ECHO_MAGIC, ...t])),
    );
    fc.assert(
      fc.property(arbitrary, (raw) => {
        const err = decodeError(raw);
        if (err !== null) expect(err).toBeInstanceOf(DecodeError);
        expect(() => classifyPayload(raw)).not.toThrow();
      }),
      { numRuns: 2000 },
    );
  });

  it('quantizing a location is idempotent and within half a step', () => {
    fc.assert(
      fc.property(fc.double({ min: -90, max: 90, noNaN: true }), fc.double({ min: -180, max: 180, noNaN: true }), (lat, lon) => {
        const q = quantizeLocation(lat, lon);
        expect(quantizeLocation(q.lat, q.lon)).toEqual(q);
        expect(Math.abs(q.lat - lat)).toBeLessThanOrEqual(0.0005 + 1e-9);
        expect(Math.abs(q.lon - lon)).toBeLessThanOrEqual(0.0005 + 1e-9);
      }),
    );
  });
});

describe('echo codec (examples)', () => {
  const known: EchoPacket = { status: 'water', household: 3, id: 0xa1f3c2, minutesSinceBulletin: 22, drill: true, location: null };

  it('has a known byte layout without a location', () => {
    const b = encodeEcho(known);
    expect(Array.from(b.subarray(0, 8))).toEqual([0xec, 0x12, 0x12, 0xa1, 0xf3, 0xc2, 0x00, 0x16]);
    expect(b.length).toBe(10);
  });

  it('encodes a location in 5 bytes', () => {
    const b = encodeEcho({ ...known, location: { lat: 35.5951, lon: -82.5512 } });
    expect(b.length).toBe(15);
    const d = decodeEcho(b);
    expect(d.location?.lat).toBeCloseTo(35.595, 6);
    expect(d.location?.lon).toBeCloseTo(-82.551, 6);
  });

  it('handles the extremes of the map', () => {
    for (const [lat, lon] of [[-90, -180], [90, 180], [0, 0]] as const) {
      expect(decodeEcho(encodeEcho({ ...known, location: { lat, lon } })).location).toEqual({ lat, lon });
    }
  });

  it('rejects bad input when encoding', () => {
    expect(() => encodeEcho({ ...known, household: 0 })).toThrow(RangeError);
    expect(() => encodeEcho({ ...known, household: 16 })).toThrow(RangeError);
    expect(() => encodeEcho({ ...known, id: 0x1000000 })).toThrow(RangeError);
    expect(() => encodeEcho({ ...known, location: { lat: 91, lon: 0 } })).toThrow(RangeError);
    expect(() => encodeEcho({ ...known, status: 'nope' as never })).toThrow(RangeError);
  });

  it('rejects unknown versions, reserved bits, wrong lengths and bulletin frames', () => {
    const b = encodeEcho(known);
    const withVersion = (v: number) => {
      const x = b.slice();
      x[1] = (v << 4) | (x[1] & 0x0f);
      return x;
    };
    expect(decodeError(withVersion(2))).toBeInstanceOf(DecodeError);
    expect(decodeError(b.subarray(0, 9))).toBeInstanceOf(DecodeError);
    expect(decodeError(new Uint8Array([...b, 0]))).toBeInstanceOf(DecodeError);
    expect(decodeError(new Uint8Array())).toBeInstanceOf(DecodeError);
    const frame = splitIntoFrames(Uint8Array.from({ length: 60 }, (_, i) => i))[0];
    expect(frame[0]).toBe(FRAME_MAGIC);
    expect(decodeError(frame)).toBeInstanceOf(DecodeError);
  });

  it('rejects a valid-CRC packet with reserved bits or a bad status', async () => {
    const { crc16 } = await import('../src/shared/crc');
    const sealed = (body: number[]) => {
      const c = crc16(Uint8Array.from(body));
      return Uint8Array.from([...body, c >>> 8, c & 0xff]);
    };
    const base = [0xec, 0x10, 0x00, 1, 2, 3, 0, 1];
    expect(decodeEcho(sealed(base)).status).toBe('safe');
    expect(decodeError(sealed([0xec, 0x14, 0x00, 1, 2, 3, 0, 1]))).toBeInstanceOf(DecodeError); // reserved flag
    expect(decodeError(sealed([0xec, 0x10, 0x80, 1, 2, 3, 0, 1]))).toBeInstanceOf(DecodeError); // reserved bit
    expect(decodeError(sealed([0xec, 0x10, 0x50, 1, 2, 3, 0, 1]))).toBeInstanceOf(DecodeError); // status 5
    expect(decodeError(sealed([0xec, 0x10, 0x0f, 1, 2, 3, 0, 1]))).toBeInstanceOf(DecodeError); // household 16
    expect(decodeError(sealed([0xec, 0x11, 0, 1, 2, 3, 0, 1, 0xff, 0xff, 0xff, 0xff, 0xff]))).toBeInstanceOf(DecodeError); // location out of range
    expect(decodeError(sealed([0xec, 0x11, 0, 1, 2, 3, 0, 1, 0, 0, 0, 0, 1]))).toBeInstanceOf(DecodeError); // reserved location bit
  });

  it('is ignored by the bulletin frame parser and classified correctly', () => {
    const b = encodeEcho(known);
    expect(parseFrame(b)).toBeNull();
    expect(classifyPayload(b)).toEqual({ kind: 'echo', packet: known });
    expect(classifyPayload(splitIntoFrames(Uint8Array.from({ length: 60 }, (_, i) => i))[0])).toEqual({ kind: 'bulletin' });
    expect(classifyPayload(new Uint8Array([1, 2, 3]))).toEqual({ kind: 'unknown' });
  });

  it('makes 24-bit ids and clamps minutes', () => {
    for (let i = 0; i < 50; i++) expect(newEchoId()).toBeLessThanOrEqual(0xffffff);
    expect(newEchoId(() => Uint8Array.from([1, 2, 3]))).toBe(0x010203);
    expect(minutesSince(0, 90_000)).toBe(1);
    expect(minutesSince(10_000, 0)).toBe(0);
    expect(minutesSince(0, 1e15)).toBe(0xffff);
  });
});
