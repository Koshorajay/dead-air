// Suggest real shelters, water and medical points near a danger zone from OpenStreetMap (Overpass API).
import type { Place } from '../shared/bulletin';
import { centroid, distance, distanceToPolygon, pointInPolygon, type LatLon } from '../shared/geo';
import { PLACE } from '../shared/i18n';

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export async function suggestPlaces(zone: LatLon[], signal?: AbortSignal): Promise<Place[]> {
  if (zone.length < 3) return [];
  const c = centroid(zone);
  const radius = Math.min(25000, Math.max(...zone.map((p) => distance(c, p))) + 4000);
  const around = `(around:${Math.round(radius)},${c[0].toFixed(5)},${c[1].toFixed(5)})`;
  const query = `[out:json][timeout:20];(
    nwr["amenity"~"^(school|community_centre|townhall)$"]${around};
    nwr["amenity"~"^(hospital|clinic)$"]${around};
    nwr["amenity"="drinking_water"]${around};
    nwr["emergency"="assembly_point"]${around};
  );out center 120;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    body: new URLSearchParams({ data: query }),
    signal,
  });
  if (!res.ok) throw new Error(`OpenStreetMap responded ${res.status}`);
  const data = (await res.json()) as { elements: OverpassElement[] };

  const pts = data.elements
    .map((e) => {
      const lat = e.lat ?? e.center?.lat;
      const lon = e.lon ?? e.center?.lon;
      if (lat === undefined || lon === undefined) return null;
      const tags = e.tags ?? {};
      const amenity = tags.amenity ?? '';
      const type =
        tags.emergency === 'assembly_point'
          ? PLACE.MEETING
          : amenity === 'hospital' || amenity === 'clinic'
            ? PLACE.MEDICAL
            : amenity === 'drinking_water'
              ? PLACE.WATER
              : PLACE.SHELTER;
      const p: LatLon = [lat, lon];
      return { type, p, name: tags.name ?? '', outside: !pointInPolygon(p, zone), edge: distanceToPolygon(p, zone) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.outside);

  // Prefer named places just outside the zone (safe, but close).
  const pick = (type: number, n: number) =>
    pts
      .filter((x) => x.type === type)
      .sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || a.edge - b.edge)
      .slice(0, n);

  return [...pick(PLACE.SHELTER, 3), ...pick(PLACE.MEDICAL, 1), ...pick(PLACE.WATER, 1), ...pick(PLACE.MEETING, 1)].map((x) => ({
    type: x.type,
    lat: x.p[0],
    lon: x.p[1],
    open: true,
    pets: false,
    accessible: true,
    power: x.type === PLACE.MEDICAL,
    label: x.name.slice(0, 20) || undefined,
  }));
}
