// The collector's list of check-ins. Pure logic: no DOM, no clock (callers pass `now`).
// De-duplicates by the anonymous id. Counts are a lower bound: overlapping sounds are lost.

import { fromHex, toHex } from './bytes';
import { ECHO_STATUSES, decodeEcho, encodeEcho, type EchoPacket, type EchoStatus } from './echo';

export const ECHO_LOG_MAX = 5000;

/** Most urgent first. Used for summaries and for choosing what to draw when there are too many. */
export const ECHO_URGENCY: readonly EchoStatus[] = ['rescue', 'medical', 'water', 'food', 'safe'];

export interface CheckIn {
  id: number;
  status: EchoStatus;
  household: number;
  drill: boolean;
  location: { lat: number; lon: number } | null;
  minutesSinceBulletin: number;
  /** Hex of the accepted packet. Two packets with the same id and the same raw are the same check-in. */
  raw: string;
  firstHeardAt: number;
  lastHeardAt: number;
  /** How many times this id was heard, repeats included. */
  heard: number;
}

export type AddResult = 'added' | 'updated' | 'duplicate' | 'stale' | 'full';

export interface EchoSummary {
  total: number;
  people: number;
  withoutLocation: number;
  byStatus: Record<EchoStatus, number>;
}

export interface StoredCheckIn {
  raw: string;
  firstHeardAt: number;
  lastHeardAt: number;
  heard: number;
}

export class EchoLog {
  private readonly byId = new Map<number, CheckIn>();
  private readonly max: number;

  constructor(opts: { max?: number } = {}) {
    this.max = opts.max ?? ECHO_LOG_MAX;
  }

  get size(): number {
    return this.byId.size;
  }

  add(input: EchoPacket, now: number): AddResult {
    // Round-trip through the wire form so what we store is canonical (location already rounded).
    const bytes = encodeEcho(input);
    const packet = decodeEcho(bytes);
    const raw = toHex(bytes);
    const have = this.byId.get(packet.id);
    if (!have) {
      if (this.byId.size >= this.max) return 'full';
      this.byId.set(packet.id, { ...packet, raw, firstHeardAt: now, lastHeardAt: now, heard: 1 });
      return 'added';
    }
    have.heard += 1;
    have.lastHeardAt = Math.max(have.lastHeardAt, now);
    if (raw === have.raw) return 'duplicate';
    if (packet.minutesSinceBulletin < have.minutesSinceBulletin) return 'stale';
    Object.assign(have, packet, { raw });
    return 'updated';
  }

  /** Sorted by first heard, then id, so output is deterministic. */
  list(): CheckIn[] {
    return [...this.byId.values()].sort((a, b) => a.firstHeardAt - b.firstHeardAt || a.id - b.id).map((c) => ({ ...c, location: c.location && { ...c.location } }));
  }

  summary(): EchoSummary {
    const byStatus = Object.fromEntries(ECHO_STATUSES.map((s) => [s, 0])) as Record<EchoStatus, number>;
    let people = 0;
    let withoutLocation = 0;
    for (const c of this.byId.values()) {
      byStatus[c.status] += 1;
      people += c.household;
      if (!c.location) withoutLocation += 1;
    }
    return { total: this.byId.size, people, withoutLocation, byStatus };
  }

  clear(): void {
    this.byId.clear();
  }

  toJSON(): StoredCheckIn[] {
    return this.list().map(({ raw, firstHeardAt, lastHeardAt, heard }) => ({ raw, firstHeardAt, lastHeardAt, heard }));
  }

  /** Rebuild from stored data. Anything invalid is skipped; this never throws. */
  static fromJSON(data: unknown, opts: { max?: number } = {}): EchoLog {
    const log = new EchoLog(opts);
    if (!Array.isArray(data)) return log;
    for (const item of data) {
      try {
        const e = item as Partial<StoredCheckIn>;
        if (typeof e.raw !== 'string' || !Number.isFinite(e.firstHeardAt) || !Number.isFinite(e.lastHeardAt)) continue;
        const packet = decodeEcho(fromHex(e.raw));
        if (log.byId.has(packet.id) || log.byId.size >= log.max) continue;
        const heard = Number.isInteger(e.heard) && (e.heard as number) >= 1 ? (e.heard as number) : 1;
        log.byId.set(packet.id, { ...packet, raw: e.raw.toLowerCase(), firstHeardAt: e.firstHeardAt as number, lastHeardAt: e.lastHeardAt as number, heard });
      } catch {
        /* stored data is untrusted: skip anything invalid */
      }
    }
    return log;
  }
}

/** The list without bookkeeping (`heard`, `lastHeardAt`). Re-adding a packet never changes this. */
export function content(log: EchoLog): Omit<CheckIn, 'heard' | 'lastHeardAt'>[] {
  return log.list().map(({ heard: _h, lastHeardAt: _l, ...rest }) => rest);
}

/** "12 Safe, 3 Need water, 1 Needs rescue", most urgent first, zero counts left out. */
export function summaryLine(s: EchoSummary, label: (status: EchoStatus, n: number) => string): string {
  return ECHO_URGENCY.filter((st) => s.byStatus[st] > 0)
    .map((st) => label(st, s.byStatus[st]))
    .join(', ');
}

export interface EchoExport {
  format: 'dead-air-echo';
  version: 1;
  exportedAt: string;
  summary: EchoSummary;
  checkIns: {
    id: string;
    status: EchoStatus;
    household: number;
    lat: number | null;
    lon: number | null;
    drill: boolean;
    minutesSinceBulletin: number;
    firstHeardAt: string;
    lastHeardAt: string;
    heard: number;
  }[];
}

export function exportEcho(log: EchoLog, now: Date): EchoExport {
  return {
    format: 'dead-air-echo',
    version: 1,
    exportedAt: now.toISOString(),
    summary: log.summary(),
    checkIns: log.list().map((c) => ({
      id: c.id.toString(16).padStart(6, '0'),
      status: c.status,
      household: c.household,
      lat: c.location?.lat ?? null,
      lon: c.location?.lon ?? null,
      drill: c.drill,
      minutesSinceBulletin: c.minutesSinceBulletin,
      firstHeardAt: new Date(c.firstHeardAt).toISOString(),
      lastHeardAt: new Date(c.lastHeardAt).toISOString(),
      heard: c.heard,
    })),
  };
}
