// An offline "radar scope" map drawn as SVG: no map tiles, no network, just the
// danger zone, the places and you, with range rings and a north mark.
import type { Bulletin } from '../bulletin';
import { centroid, distance, type LatLon } from '../geo';
import { placeIcon, placeTypeName, t, type Lang } from '../i18n';
import { PLACE } from '../i18n';
import { icon } from '../icons';
import { esc } from './dom';

const SIZE = 360;
const PAD = 34;

export interface RadarOptions {
  user?: LatLon | null;
  target?: LatLon | null;
  heading?: number | null;
  lang: Lang;
  compact?: boolean;
}

export function renderRadar(b: Bulletin, o: RadarOptions): string {
  const pts: LatLon[] = [...b.zone, ...b.places.map((p) => [p.lat, p.lon] as LatLon)];
  const center = centroid(pts.length ? pts : [[0, 0]]);
  const userNear = o.user && distance(o.user, center) < 40000 ? o.user : null;
  const all = userNear ? [...pts, userNear] : pts;

  const kx = Math.cos((center[0] * Math.PI) / 180) * 111320;
  const ky = 110574;
  const proj = (p: LatLon) => [(p[1] - center[1]) * kx, (p[0] - center[0]) * ky] as const;
  const xy = all.map(proj);
  const extent = Math.max(300, ...xy.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))));
  const scale = (SIZE / 2 - PAD) / extent;
  const toSvg = (p: LatLon) => {
    const [x, y] = proj(p);
    return [SIZE / 2 + x * scale, SIZE / 2 - y * scale] as const;
  };

  // Range rings at a "nice" distance.
  const nice = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000];
  const ringM = nice.find((n) => n * scale >= SIZE / 7) ?? 50000;
  const ringLabel = ringM >= 1000 ? `${ringM / 1000} km` : `${ringM} m`;
  const rings = [1, 2, 3]
    .map((k) => `<circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${k * ringM * scale}" class="ring"/>`)
    .join('');

  const zonePath = b.zone.length >= 3 ? b.zone.map((p) => toSvg(p).map((v) => v.toFixed(1)).join(',')).join(' ') : '';

  const targetKey = o.target ? `${o.target[0]},${o.target[1]}` : '';
  const places = b.places
    .map((p) => {
      const [x, y] = toSvg([p.lat, p.lon]);
      const isTarget = `${p.lat},${p.lon}` === targetKey;
      const danger = p.type === PLACE.HAZARD;
      const label = p.label || placeTypeName(p.type, o.lang);
      return `<g class="blip ${danger ? 'danger' : ''} ${isTarget ? 'target' : ''}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        ${isTarget ? '<circle r="17" class="target-ring"/>' : ''}
        <circle r="11" class="blip-bg"/>
        <g transform="translate(-7,-7)">${icon(placeIcon(p.type), 14)}</g>
        ${o.compact ? '' : `<text y="24" text-anchor="middle">${esc(label.slice(0, 18))}</text>`}
      </g>`;
    })
    .join('');

  let user = '';
  if (userNear) {
    const [x, y] = toSvg(userNear);
    user = `<g class="you" transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
      <circle r="16" class="you-pulse"/><circle r="6.5" class="you-dot"/>
      ${o.compact ? '' : `<text y="-13" text-anchor="middle">${esc(t('you', o.lang))}</text>`}
    </g>`;
    if (o.target) {
      const [tx, ty] = toSvg(o.target);
      user = `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" class="route"/>` + user;
    }
  }

  return `<svg class="radar" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-label="${esc(t('danger_zone', o.lang))}">
    <defs>
      <pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="7" class="hatch-line"/>
      </pattern>
      <radialGradient id="scopeGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="rgba(109,255,179,0.10)"/><stop offset="100%" stop-color="rgba(109,255,179,0)"/>
      </radialGradient>
    </defs>
    <rect width="${SIZE}" height="${SIZE}" class="scope-bg"/>
    <circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${SIZE / 2 - 6}" fill="url(#scopeGlow)"/>
    ${rings}
    <line x1="${SIZE / 2}" y1="8" x2="${SIZE / 2}" y2="${SIZE - 8}" class="axis"/>
    <line x1="8" y1="${SIZE / 2}" x2="${SIZE - 8}" y2="${SIZE / 2}" class="axis"/>
    ${zonePath ? `<polygon points="${zonePath}" class="zone"/><polygon points="${zonePath}" class="zone-hatch" fill="url(#hatch)"/>` : ''}
    ${places}
    ${user}
    <g class="north" transform="translate(${SIZE - 26},28)"><path d="M0,-14 L6,6 L0,2 L-6,6 Z"/><text y="20" text-anchor="middle">N</text></g>
    <text x="14" y="${SIZE - 14}" class="scale">◯ ${ringLabel}</text>
  </svg>`;
}
