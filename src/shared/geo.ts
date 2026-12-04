// Small geodesy helpers. Everything here works offline.

/** [latitude, longitude] in degrees. */
export type LatLon = [number, number];

const EARTH_RADIUS_M = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Great-circle distance in metres. */
export function distance(a: LatLon, b: LatLon): number {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from true north (0..360). */
export function bearing(a: LatLon, b: LatLon): number {
  const φ1 = rad(a[0]);
  const φ2 = rad(b[0]);
  const Δλ = rad(b[1] - a[1]);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached by travelling `meters` from `start` on `bearingDeg`. */
export function destination(start: LatLon, bearingDeg: number, meters: number): LatLon {
  const δ = meters / EARTH_RADIUS_M;
  const θ = rad(bearingDeg);
  const φ1 = rad(start[0]);
  const λ1 = rad(start[1]);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [deg(φ2), ((deg(λ2) + 540) % 360) - 180];
}

/** Ray-casting point-in-polygon test (fine for city-sized polygons). */
export function pointInPolygon(p: LatLon, poly: LatLon[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  const [y, x] = p;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    const crosses = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** Distance in metres from p to the nearest edge of the polygon (0 if inside). */
export function distanceToPolygon(p: LatLon, poly: LatLon[]): number {
  if (poly.length === 0) return Infinity;
  if (pointInPolygon(p, poly)) return 0;
  // Project to a local flat plane around p; accurate enough for guidance text.
  const kx = Math.cos(rad(p[0])) * 111320;
  const ky = 110574;
  const pts = poly.map(([la, lo]) => [(lo - p[1]) * kx, (la - p[0]) * ky] as const);
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** Regular polygon approximating a circle. */
export function circlePolygon(center: LatLon, radiusM: number, points = 12): LatLon[] {
  return Array.from({ length: points }, (_, i) => destination(center, (360 / points) * i, radiusM));
}

/** Wrap a longitude into -180..180. */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** Mean position. Longitudes are unwrapped around the first point so shapes crossing ±180° work. */
export function centroid(points: LatLon[]): LatLon {
  if (points.length === 0) return [0, 0];
  const lon0 = points[0][1];
  let lat = 0;
  let lon = 0;
  for (const [la, lo] of points) {
    lat += la;
    lon += lon0 + wrapLon(lo - lon0);
  }
  return [lat / points.length, wrapLon(lon / points.length)];
}

/** Reduce a polygon to at most `maxPoints` vertices with Douglas-Peucker, growing tolerance as needed. */
export function simplifyPolygon(poly: LatLon[], maxPoints: number): LatLon[] {
  if (poly.length <= maxPoints) return poly.slice();
  const dp = (pts: LatLon[], eps: number): LatLon[] => {
    if (pts.length < 3) return pts;
    const [a, b] = [pts[0], pts[pts.length - 1]];
    let maxD = -1;
    let idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = perpendicular(pts[i], a, b);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD <= eps) return [a, b];
    const left = dp(pts.slice(0, idx + 1), eps);
    const right = dp(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  };
  let eps = 0.0005;
  let out = poly;
  for (let i = 0; i < 30 && out.length > maxPoints; i++) {
    out = dp(poly, eps);
    eps *= 1.6;
  }
  if (out.length > maxPoints) {
    const step = out.length / maxPoints;
    out = Array.from({ length: maxPoints }, (_, i) => out[Math.floor(i * step)]);
  }
  // Drop the duplicated closing vertex if present.
  if (out.length > 3 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out = out.slice(0, -1);
  return out;
}

function perpendicular(p: LatLon, a: LatLon, b: LatLon): number {
  const [x, y] = [p[1], p[0]];
  const [x1, y1] = [a[1], a[0]];
  const [x2, y2] = [b[1], b[0]];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(x - x1, y - y1);
  return Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / len;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export function cardinal(bearingDeg: number): (typeof CARDINALS)[number] {
  return CARDINALS[Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8];
}

export function formatDistance(m: number): string {
  if (!Number.isFinite(m)) return '—';
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  if (m < 9500) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000).toLocaleString('en')} km`;
}

/** Rough walking time at 4.5 km/h. */
export function walkMinutes(m: number): number {
  return Math.max(1, Math.round(m / 75));
}
