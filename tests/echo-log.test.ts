import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ECHO_STATUSES, encodeEcho, type EchoPacket } from '../src/shared/echo';
import { EchoLog, content, exportEcho, summaryLine } from '../src/shared/echo-log';
import { collectPayload } from '../src/shared/echo-collector';
import { echoSchedule, ECHO_FIRST_DELAY_MS, ECHO_REPEAT_GAP_MS } from '../src/shared/echo-tx';
import { Reassembler, parseFrame, splitIntoFrames } from '../src/shared/frames';
import { packetArb } from './echo-arb';

// Few distinct ids so that repeats and updates actually happen.
const smallIdPacket = packetArb.chain((p) => fc.integer({ min: 0, max: 7 }).map((id) => ({ ...p, id })));
const timedList = fc.array(fc.tuple(smallIdPacket, fc.integer({ min: 0, max: 1_000_000 })), { maxLength: 60 });

const fill = (entries: [EchoPacket, number][], log = new EchoLog()) => {
  for (const [p, t] of entries) log.add(p, t);
  return log;
};

describe('echo log (properties)', () => {
  it('adding the same packets twice gives the same list as adding them once', () => {
    fc.assert(
      fc.property(timedList, (entries) => {
        const once = fill(entries);
        const twice = fill(entries, fill(entries.map(([p, t]) => [p, t])));
        expect(content(twice)).toEqual(content(once));
        expect(twice.summary()).toEqual(once.summary());
      }),
      { numRuns: 300 },
    );
  });

  it('adding one packet again changes nothing but the heard count', () => {
    fc.assert(
      fc.property(packetArb, fc.integer({ min: 0, max: 1e6 }), fc.integer({ min: 1, max: 5 }), (p, t, n) => {
        const log = new EchoLog();
        expect(log.add(p, t)).toBe('added');
        const before = content(log);
        for (let i = 0; i < n; i++) expect(log.add(p, t + 1 + i)).toBe('duplicate');
        expect(content(log)).toEqual(before);
        expect(log.list()[0].heard).toBe(n + 1);
      }),
    );
  });

  it('does not depend on arrival order when each id has distinct minutes', () => {
    fc.assert(
      fc.property(
        fc.array(packetArb, { maxLength: 40 }).map((ps) => {
          const seen = new Set<number>();
          return ps.filter((p) => !seen.has(p.id) && seen.add(p.id)); // unique ids
        }),
        fc.integer(),
        (packets, seed) => {
          const a = new EchoLog();
          const b = new EchoLog();
          packets.forEach((p) => a.add(p, 5));
          [...packets].sort((x, y) => ((x.id * 31 + seed) % 97) - ((y.id * 31 + seed) % 97)).forEach((p) => b.add(p, 5));
          expect(content(b)).toEqual(content(a));
        },
      ),
    );
  });

  it('summary matches an independent count', () => {
    fc.assert(
      fc.property(timedList, (entries) => {
        const log = fill(entries);
        // reference model: the winning packet per id is the latest one with the highest minutes
        const model = new Map<number, EchoPacket>();
        for (const [p] of entries) {
          const cur = model.get(p.id);
          if (!cur || p.minutesSinceBulletin >= cur.minutesSinceBulletin) model.set(p.id, p);
        }
        const s = log.summary();
        expect(s.total).toBe(model.size);
        expect(s.people).toBe([...model.values()].reduce((n, p) => n + p.household, 0));
        expect(s.withoutLocation).toBe([...model.values()].filter((p) => !p.location).length);
        for (const st of ECHO_STATUSES) expect(s.byStatus[st]).toBe([...model.values()].filter((p) => p.status === st).length);
        expect(Object.values(s.byStatus).reduce((a, b) => a + b, 0)).toBe(s.total);
      }),
      { numRuns: 300 },
    );
  });

  it('never grows past its limit and says "full"', () => {
    fc.assert(
      fc.property(fc.array(packetArb, { maxLength: 30 }), (ps) => {
        const log = new EchoLog({ max: 5 });
        for (const p of ps) {
          const had = log.list().some((c) => c.id === p.id);
          const r = log.add(p, 1);
          if (!had && log.size === 5 && r === 'full') expect(log.list().some((c) => c.id === p.id)).toBe(false);
          expect(log.size).toBeLessThanOrEqual(5);
        }
      }),
    );
  });

  it('survives a JSON round trip and skips garbage', () => {
    fc.assert(
      fc.property(timedList, (entries) => {
        const log = fill(entries);
        const back = EchoLog.fromJSON(JSON.parse(JSON.stringify(log.toJSON())));
        expect(back.list()).toEqual(log.list());
      }),
      { numRuns: 100 },
    );
    expect(EchoLog.fromJSON('nope').size).toBe(0);
    expect(EchoLog.fromJSON([null, 3, { raw: 'zz' }, { raw: 'ec', firstHeardAt: 1, lastHeardAt: 1 }]).size).toBe(0);
  });
});

describe('echo log (examples)', () => {
  const p: EchoPacket = { status: 'water', household: 3, id: 0xa1f3c2, minutesSinceBulletin: 22, drill: false, location: { lat: 35.595, lon: -82.551 } };

  it('replaces on newer content, ignores older content, keeps first heard time', () => {
    const log = new EchoLog();
    expect(log.add(p, 100)).toBe('added');
    expect(log.add({ ...p, status: 'safe', minutesSinceBulletin: 30 }, 200)).toBe('updated');
    expect(log.add({ ...p, status: 'rescue', minutesSinceBulletin: 10 }, 300)).toBe('stale');
    const [c] = log.list();
    expect(c.status).toBe('safe');
    expect(c.firstHeardAt).toBe(100);
    expect(c.lastHeardAt).toBe(300);
    expect(c.heard).toBe(3);
  });

  it('builds the summary line, most urgent first', () => {
    const line = summaryLine({ total: 16, people: 20, withoutLocation: 0, byStatus: { safe: 12, water: 3, food: 0, medical: 0, rescue: 1 } }, (s, n) => `${n} ${s}`);
    expect(line).toBe('1 rescue, 3 water, 12 safe');
  });

  it('exports a deterministic, documented format', () => {
    const log = new EchoLog();
    log.add({ ...p, id: 2 }, Date.UTC(2026, 11, 4, 10, 2, 11));
    log.add({ ...p, id: 1, location: null, drill: true }, Date.UTC(2026, 11, 4, 10, 2, 11));
    const out = exportEcho(log, new Date(Date.UTC(2026, 11, 4, 10, 15)));
    expect(out.format).toBe('dead-air-echo');
    expect(out.version).toBe(1);
    expect(out.exportedAt).toBe('2026-12-04T10:15:00.000Z');
    expect(out.summary.total).toBe(2);
    expect(out.checkIns.map((c) => c.id)).toEqual(['000001', '000002']);
    expect(out.checkIns[0]).toMatchObject({ lat: null, lon: null, drill: true, household: 3, status: 'water', heard: 1 });
    expect(Object.keys(out.checkIns[0]).sort()).toEqual(['drill', 'firstHeardAt', 'heard', 'household', 'id', 'lastHeardAt', 'lat', 'lon', 'minutesSinceBulletin', 'status']);
  });
});

describe('routing', () => {
  const bulletin = Uint8Array.from({ length: 120 }, (_, i) => (i * 7) & 0xff);

  it('lets only Echo packets into the log', () => {
    const log = new EchoLog();
    const echo = encodeEcho({ status: 'safe', household: 1, id: 5, minutesSinceBulletin: 0, drill: false, location: null });
    for (const f of splitIntoFrames(bulletin)) expect(collectPayload(f, log, 1)).toBe('ignored');
    expect(collectPayload(new Uint8Array([1, 2, 3]), log, 1)).toBe('ignored');
    expect(collectPayload(echo, log, 1)).toBe('added');
    expect(collectPayload(echo, log, 2)).toBe('duplicate');
    expect(log.size).toBe(1);
  });

  it('keeps Echo packets out of the bulletin path', () => {
    const echo = encodeEcho({ status: 'safe', household: 1, id: 5, minutesSinceBulletin: 0, drill: false, location: null });
    expect(parseFrame(echo)).toBeNull();
    expect(new Reassembler().push(echo)).toBeNull();
  });
});

describe('echo schedule', () => {
  it('stays inside the documented ranges', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }), fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }), (a, b) => {
        const vals = [a, b];
        const s = echoSchedule(() => vals.shift()!);
        expect(s.firstDelayMs).toBeGreaterThanOrEqual(ECHO_FIRST_DELAY_MS[0]);
        expect(s.firstDelayMs).toBeLessThanOrEqual(ECHO_FIRST_DELAY_MS[1]);
        expect(s.gapMs).toBeGreaterThanOrEqual(ECHO_REPEAT_GAP_MS[0]);
        expect(s.gapMs).toBeLessThanOrEqual(ECHO_REPEAT_GAP_MS[1]);
      }),
    );
  });
});
