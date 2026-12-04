// Live public alert feeds, mapped onto DEAD AIR hazards and phrase codes.
// NWS (US National Weather Service) and USGS (global earthquakes) are free, keyless and CORS-enabled.
import type { Message, Severity } from '../shared/bulletin';
import { centroid, circlePolygon, simplifyPolygon, type LatLon } from '../shared/geo';
import { HAZARD, phraseByKey } from '../shared/i18n';

export interface AlertItem {
  id: string;
  source: 'nws' | 'usgs';
  title: string;
  area: string;
  severity: Severity;
  hazard: number;
  zone: LatLon[];
  center: LatLon;
  messages: Message[];
  expires?: number;
  /** Official text, kept unchanged. Used as input for the optional on-device AI step. */
  headline?: string;
  description?: string;
  instruction?: string;
}

const codes = (keys: string[]): Message[] =>
  keys.map((k) => phraseByKey(k)).filter((p): p is NonNullable<typeof p> => !!p && p.param === 'none').map((p) => ({ code: p.code }));

interface Rule {
  match: RegExp;
  hazard: number;
  phrases: string[];
}

// Ordered: first match wins.
const NWS_RULES: Rule[] = [
  { match: /tsunami/i, hazard: HAZARD.TSUNAMI, phrases: ['GO_INLAND', 'HIGHER_GROUND', 'STAY_TUNED'] },
  { match: /tornado/i, hazard: HAZARD.TORNADO, phrases: ['INTERIOR_ROOM', 'STAY_INDOORS', 'STAY_TUNED'] },
  { match: /hurricane|tropical storm|typhoon|storm surge/i, hazard: HAZARD.HURRICANE, phrases: ['SHELTERS_OPEN', 'BRING_ESSENTIALS', 'NO_GENERATOR_INSIDE', 'STAY_TUNED'] },
  { match: /flood/i, hazard: HAZARD.FLOOD, phrases: ['HIGHER_GROUND', 'NO_FLOODWATER', 'AVOID_TRAVEL', 'STAY_TUNED'] },
  { match: /fire|red flag|smoke/i, hazard: HAZARD.WILDFIRE, phrases: ['CLOSE_WINDOWS', 'COVER_FACE', 'BRING_ESSENTIALS', 'STAY_TUNED'] },
  { match: /earthquake/i, hazard: HAZARD.EARTHQUAKE, phrases: ['DROP_COVER', 'AFTERSHOCKS', 'POWER_LINES'] },
  { match: /blizzard|winter|ice storm|snow|freez|cold|chill/i, hazard: HAZARD.WINTER, phrases: ['AVOID_TRAVEL', 'NO_GENERATOR_INSIDE', 'CHECK_NEIGHBORS'] },
  { match: /heat/i, hazard: HAZARD.HEAT, phrases: ['STAY_INDOORS', 'CHECK_NEIGHBORS', 'SAVE_BATTERY'] },
  { match: /hazardous materials|chemical|shelter in place|radiological|nuclear/i, hazard: HAZARD.CHEMICAL, phrases: ['STAY_INDOORS', 'CLOSE_WINDOWS', 'STAY_TUNED'] },
  { match: /evacuation/i, hazard: HAZARD.CIVIL, phrases: ['EVACUATE_NOW', 'BRING_ESSENTIALS', 'STAY_TUNED'] },
  { match: /thunderstorm|wind|squall|dust/i, hazard: HAZARD.STORM, phrases: ['STAY_INDOORS', 'POWER_LINES', 'STAY_TUNED'] },
  { match: /landslide|debris flow|avalanche/i, hazard: HAZARD.LANDSLIDE, phrases: ['AVOID_ZONE', 'AVOID_TRAVEL', 'STAY_TUNED'] },
  { match: /civil|law enforcement|911|power outage|water/i, hazard: HAZARD.CIVIL, phrases: ['STAY_INDOORS', 'STAY_TUNED'] },
];

// Extra phrases suggested by the official instruction text.
const INSTRUCTION_HINTS: [RegExp, string][] = [
  [/evacuat/i, 'EVACUATE_NOW'],
  [/higher ground/i, 'HIGHER_GROUND'],
  [/turn around|flooded road|do not drive/i, 'NO_FLOODWATER'],
  [/basement|interior room|lowest floor/i, 'INTERIOR_ROOM'],
  [/generator/i, 'NO_GENERATOR_INSIDE'],
  [/power line/i, 'POWER_LINES'],
  [/neighbo|elderly/i, 'CHECK_NEIGHBORS'],
  [/boil/i, 'BOIL_WATER'],
  [/windows/i, 'CLOSE_WINDOWS'],
  [/stay indoors|remain indoors|shelter in place/i, 'STAY_INDOORS'],
];

export function suggestFromText(event: string, instruction = ''): { hazard: number; messages: Message[] } {
  const rule = NWS_RULES.find((r) => r.match.test(event)) ?? { hazard: HAZARD.OTHER, phrases: ['STAY_TUNED'] };
  const keys = [...rule.phrases];
  for (const [re, key] of INSTRUCTION_HINTS) if (re.test(instruction) && !keys.includes(key)) keys.splice(Math.max(0, keys.length - 1), 0, key);
  return { hazard: rule.hazard, messages: codes(keys.slice(0, 6)) };
}

const SEVERITY: Record<string, Severity> = { Extreme: 3, Severe: 2, Moderate: 1 };

interface NwsFeature {
  id: string;
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: number[][][] | number[][][][] } | null;
  properties: { event: string; areaDesc: string; severity: string; instruction?: string | null; description?: string | null; expires?: string; headline?: string | null };
}

export async function fetchNws(signal?: AbortSignal): Promise<AlertItem[]> {
  const res = await fetch('https://api.weather.gov/alerts/active?status=actual&message_type=alert,update', {
    signal,
    headers: { Accept: 'application/geo+json' },
  });
  if (!res.ok) throw new Error(`NWS responded ${res.status}`);
  const data = (await res.json()) as { features: NwsFeature[] };
  const items: AlertItem[] = [];
  for (const f of data.features) {
    if (!f.geometry) continue;
    const ring = (f.geometry.type === 'Polygon' ? (f.geometry.coordinates as number[][][])[0] : (f.geometry.coordinates as number[][][][])[0][0]) ?? [];
    if (ring.length < 4) continue;
    const zone = simplifyPolygon(ring.map(([lon, lat]) => [lat, lon] as LatLon), 16);
    const { hazard, messages } = suggestFromText(f.properties.event, f.properties.instruction ?? '');
    items.push({
      id: f.id,
      source: 'nws',
      title: f.properties.event,
      area: f.properties.areaDesc,
      severity: SEVERITY[f.properties.severity] ?? 0,
      hazard,
      zone,
      center: centroid(zone),
      messages,
      expires: f.properties.expires ? Date.parse(f.properties.expires) : undefined,
      headline: f.properties.headline ?? undefined,
      description: f.properties.description ?? undefined,
      instruction: f.properties.instruction ?? undefined,
    });
  }
  return items.sort((a, b) => b.severity - a.severity).slice(0, 60);
}

interface UsgsFeature {
  id: string;
  geometry: { coordinates: [number, number, number] };
  properties: { mag: number; place: string; time: number };
}

export async function fetchUsgs(signal?: AbortSignal): Promise<AlertItem[]> {
  const res = await fetch('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson', { signal });
  if (!res.ok) throw new Error(`USGS responded ${res.status}`);
  const data = (await res.json()) as { features: UsgsFeature[] };
  return data.features.slice(0, 40).map((f) => {
    const [lon, lat] = f.geometry.coordinates;
    const mag = f.properties.mag;
    const radiusKm = Math.max(4, Math.min(150, 10 ** (0.43 * mag - 1.2)));
    const severity: Severity = mag >= 7 ? 3 : mag >= 6 ? 2 : mag >= 5 ? 1 : 0;
    const center: LatLon = [lat, lon];
    return {
      id: f.id,
      source: 'usgs' as const,
      title: `M${mag.toFixed(1)} earthquake`,
      area: f.properties.place,
      severity,
      hazard: HAZARD.EARTHQUAKE,
      zone: circlePolygon(center, radiusKm * 1000, 12),
      center,
      messages: codes(['DROP_COVER', 'AFTERSHOCKS', 'POWER_LINES', 'IF_TRAPPED']),
      expires: f.properties.time + 24 * 3600 * 1000,
      headline: `M${mag.toFixed(1)} earthquake, ${f.properties.place}`,
    };
  });
}
