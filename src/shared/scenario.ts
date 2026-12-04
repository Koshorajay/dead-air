// A ready-made drill bulletin built around any location, so anyone can try DEAD AIR
// wherever they are (the judges' phones will get a danger zone around them).

import type { Bulletin, Place } from './bulletin';
import { circlePolygon, destination, type LatLon } from './geo';
import { HAZARD, PLACE, phraseByKey } from './i18n';
import { DEMO_ISSUER } from './seal';

const code = (key: string) => {
  const p = phraseByKey(key);
  if (!p) throw new Error(`Unknown phrase ${key}`);
  return p.code;
};

export function roundToMinute(ms: number): number {
  return Math.round(ms / 60000) * 60000;
}

export function demoPlaces(center: LatLon): Place[] {
  const at = (bearing: number, m: number) => destination(center, bearing, m);
  const [s1, s2, w, med, ch] = [at(35, 2100), at(220, 2500), at(95, 1800), at(350, 2300), at(160, 1900)];
  return [
    { type: PLACE.SHELTER, lat: s1[0], lon: s1[1], open: true, pets: true, accessible: true, power: true, label: 'North School' },
    { type: PLACE.SHELTER, lat: s2[0], lon: s2[1], open: true, pets: false, accessible: true, power: false, label: 'Riverside Hall' },
    { type: PLACE.WATER, lat: w[0], lon: w[1], open: true, pets: false, accessible: true, power: false, label: 'Water truck' },
    { type: PLACE.MEDICAL, lat: med[0], lon: med[1], open: true, pets: false, accessible: true, power: true, label: 'First aid' },
    { type: PLACE.CHARGING, lat: ch[0], lon: ch[1], open: true, pets: false, accessible: true, power: true, label: 'Library' },
  ];
}

export function demoBulletin(center: LatLon, now = Date.now(), serial = 1): Bulletin {
  const issuedAt = roundToMinute(now);
  return {
    issuerId: DEMO_ISSUER.id,
    serial,
    issuedAt,
    validMinutes: 6 * 60,
    hazard: HAZARD.FLOOD,
    severity: 3,
    drill: true,
    zone: circlePolygon(center, 1300, 10),
    places: demoPlaces(center),
    messages: [
      { code: code('HIGHER_GROUND') },
      { code: code('NO_FLOODWATER') },
      { code: code('SHELTERS_OPEN') },
      { code: code('PETS_WELCOME') },
      { code: code('WATER_AT'), param: issuedAt + 90 * 60000 },
      { code: code('STAY_TUNED') },
    ],
    nextBroadcastAt: issuedAt + 30 * 60000,
  };
}
