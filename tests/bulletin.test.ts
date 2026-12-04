import { describe, expect, it } from 'vitest';
import { decodeBulletin, encodeBulletin, BulletinError, type Bulletin } from '../src/shared/bulletin';
import { DecodeError } from '../src/shared/bytes';
import { demoBulletin } from '../src/shared/scenario';
import { circlePolygon } from '../src/shared/geo';

const CENTER: [number, number] = [35.5951, -82.5515];
const NOW = Date.UTC(2026, 11, 4, 14, 7);

function expectClose(a: Bulletin, b: Bulletin) {
  expect(a.issuerId).toBe(b.issuerId);
  expect(a.serial).toBe(b.serial);
  expect(a.issuedAt).toBe(b.issuedAt);
  expect(a.validMinutes).toBe(b.validMinutes);
  expect(a.hazard).toBe(b.hazard);
  expect(a.severity).toBe(b.severity);
  expect(a.drill).toBe(b.drill);
  expect(a.nextBroadcastAt).toBe(b.nextBroadcastAt);
  expect(a.zone.length).toBe(b.zone.length);
  a.zone.forEach((p, i) => {
    expect(Math.abs(p[0] - b.zone[i][0])).toBeLessThan(6e-5);
    expect(Math.abs(p[1] - b.zone[i][1])).toBeLessThan(6e-5);
  });
  expect(a.places.length).toBe(b.places.length);
  a.places.forEach((p, i) => {
    const q = b.places[i];
    expect([p.type, p.open, p.pets, p.accessible, p.power, p.label]).toEqual([q.type, q.open, q.pets, q.accessible, q.power, q.label]);
    expect(Math.abs(p.lat - q.lat)).toBeLessThan(6e-5);
    expect(Math.abs(p.lon - q.lon)).toBeLessThan(6e-5);
  });
  expect(a.messages.map((m) => [m.code, m.param])).toEqual(b.messages.map((m) => [m.code, m.param]));
}

describe('bulletin codec', () => {
  it('round-trips the demo bulletin', () => {
    const b = demoBulletin(CENTER, NOW);
    const decoded = decodeBulletin(encodeBulletin(b));
    expect(decoded.signed).toBe(false);
    expectClose(decoded.bulletin, b);
  });

  it('stays small enough to broadcast in seconds', () => {
    const bytes = encodeBulletin(demoBulletin(CENTER, NOW), new Uint8Array(64));
    // 5 places with names, a 10-point zone, 6 messages and a seal: well under 6 frames.
    expect(bytes.length).toBeLessThan(250);
  });

  it('rejects a corrupted byte via the checksum', () => {
    const bytes = encodeBulletin(demoBulletin(CENTER, NOW));
    bytes[20] ^= 0x01;
    expect(() => decodeBulletin(bytes)).toThrow(DecodeError);
  });

  it('rejects truncated input', () => {
    const bytes = encodeBulletin(demoBulletin(CENTER, NOW));
    expect(() => decodeBulletin(bytes.slice(0, bytes.length - 3))).toThrow(DecodeError);
  });

  it('keeps unknown phrase codes (from a newer phrasebook) decodable', () => {
    const b = { ...demoBulletin(CENTER, NOW), messages: [{ code: 9000, kind: 'time' as const, param: NOW + 3600000 }] };
    const decoded = decodeBulletin(encodeBulletin(b));
    expect(decoded.bulletin.messages[0]).toEqual({ code: 9000, kind: 'time', param: NOW + 3600000 });
  });

  it('handles zones that cross the antimeridian', () => {
    const b = { ...demoBulletin([-17.7, 179.99], NOW), zone: circlePolygon([-17.7, 179.99], 5000, 8) };
    const decoded = decodeBulletin(encodeBulletin(b));
    decoded.bulletin.zone.forEach((p, i) => {
      const dLon = Math.abs(((p[1] - b.zone[i][1] + 540) % 360) - 180);
      expect(dLon).toBeLessThan(6e-5);
    });
  });

  it('refuses places too far from the zone', () => {
    const b = demoBulletin(CENTER, NOW);
    b.places[0] = { ...b.places[0], lat: CENTER[0] + 5 };
    expect(() => encodeBulletin(b)).toThrow(BulletinError);
  });
});
