import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import phrases from '../src/shared/i18n/phrases.json';
import {
  SUGGEST_MAX, buildPrompt, parseAnswer, responseSchema, sanitizeKeys, suggestWithModel, suggestableKeys,
  type Availability, type SuggestModel,
} from '../src/station/ai-suggest';

const VALID = suggestableKeys();
const ALL_KEYS = (phrases as { key: string }[]).map((p) => p.key);
const RULES = ['STAY_INDOORS', 'STAY_TUNED'];
const ALERT = { event: 'Flood Warning', headline: 'Flood Warning issued', description: 'Rivers rising fast.', instruction: 'Move to higher ground.' };

function fake(answer: string | (() => string | Promise<string>), availability: Availability | 'throw' = 'available'): SuggestModel & { calls: { input: string; schema: object }[] } {
  const calls: { input: string; schema: object }[] = [];
  return {
    calls,
    availability: async () => {
      if (availability === 'throw') throw new Error('boom');
      return availability;
    },
    prompt: async (input, schema) => {
      calls.push({ input, schema });
      return typeof answer === 'function' ? answer() : answer;
    },
  };
}
const json = (v: unknown) => JSON.stringify(v);

describe('sanitizeKeys', () => {
  it('keeps valid keys in order and drops unknown, repeated, non-string and parameter keys', () => {
    const withParam = (phrases as { key: string; param: string }[]).find((p) => p.param !== 'none')!.key;
    expect(sanitizeKeys({ phrases: ['HIGHER_GROUND', 'NOPE', 'HIGHER_GROUND', 5, null, withParam, 'higher_ground', 'STAY_TUNED'] })).toEqual(['HIGHER_GROUND', 'STAY_TUNED']);
  });
  it('accepts a bare array, rejects other shapes', () => {
    expect(sanitizeKeys(['STAY_TUNED'])).toEqual(['STAY_TUNED']);
    for (const bad of [undefined, null, 3, 'STAY_TUNED', {}, { phrases: 'STAY_TUNED' }]) expect(sanitizeKeys(bad)).toEqual([]);
  });
  it('caps at 6', () => {
    expect(sanitizeKeys(VALID)).toHaveLength(SUGGEST_MAX);
  });
});

describe('suggestWithModel', () => {
  it('returns AI keys when the answer is valid', async () => {
    const m = fake(json({ phrases: ['EVACUATE_NOW', 'HIGHER_GROUND'] }));
    expect(await suggestWithModel(m, ALERT, RULES)).toEqual({ keys: ['EVACUATE_NOW', 'HIGHER_GROUND'], source: 'ai' });
  });
  it('drops unknown keys and keeps the rest', async () => {
    const m = fake(json({ phrases: ['MADE_UP', 'HIGHER_GROUND'] }));
    expect((await suggestWithModel(m, ALERT, RULES)).keys).toEqual(['HIGHER_GROUND']);
  });
  it('falls back to rules when nothing valid is left', async () => {
    for (const answer of ['not json', json({ phrases: ['X', 'Y'] }), json({ phrases: [] }), '', json(42)]) {
      expect(await suggestWithModel(fake(answer), ALERT, RULES)).toEqual({ keys: RULES, source: 'rules', reason: 'empty' });
    }
  });
  it('falls back with a reason for each availability state and a missing API', async () => {
    expect((await suggestWithModel(null, ALERT, RULES)).reason).toBe('unsupported');
    expect((await suggestWithModel(fake('{}', 'unavailable'), ALERT, RULES)).reason).toBe('unsupported');
    expect((await suggestWithModel(fake('{}', 'downloadable'), ALERT, RULES)).reason).toBe('not-downloaded');
    expect((await suggestWithModel(fake('{}', 'downloading'), ALERT, RULES)).reason).toBe('downloading');
    expect((await suggestWithModel(fake('{}', 'throw'), ALERT, RULES)).reason).toBe('unsupported');
  });
  it('does not call prompt when the model is not available', async () => {
    const m = fake(json({ phrases: ['STAY_TUNED'] }), 'downloadable');
    await suggestWithModel(m, ALERT, RULES);
    expect(m.calls).toHaveLength(0);
  });
  it('falls back when prompt throws', async () => {
    const m = fake(() => {
      throw new Error('session failed');
    });
    expect(await suggestWithModel(m, ALERT, RULES)).toEqual({ keys: RULES, source: 'rules', reason: 'failed' });
  });
  it('falls back on timeout', async () => {
    const m = fake(() => new Promise<string>(() => {}));
    expect(await suggestWithModel(m, ALERT, RULES, 20)).toEqual({ keys: RULES, source: 'rules', reason: 'failed' });
  });
  it('sends the alert text, every suggestable key with its English text, and a schema with maxItems 6', async () => {
    const m = fake(json({ phrases: ['STAY_TUNED'] }));
    await suggestWithModel(m, ALERT, RULES);
    const { input, schema } = m.calls[0];
    for (const t of [ALERT.event, ALERT.headline, ALERT.description, ALERT.instruction]) expect(input).toContain(t);
    for (const p of phrases as { key: string; param: string; text: { en: string } }[]) {
      if (p.param === 'none') expect(input).toContain(`${p.key}: ${p.text.en}`);
      else expect(input).not.toContain(`${p.key}: `);
    }
    const s = schema as { properties: { phrases: { maxItems: number; items: { enum: string[] } } } };
    expect(s.properties.phrases.maxItems).toBe(6);
    expect(s.properties.phrases.items.enum).toEqual(VALID);
    expect(responseSchema()).toEqual(schema);
  });
  it('cuts very long alert text', () => {
    expect(buildPrompt({ event: 'x', description: 'a'.repeat(100_000) }).length).toBeLessThan(10_000);
  });
});

describe('properties: whatever the model returns', () => {
  const junk = fc.oneof(fc.string(), fc.integer(), fc.constant(null), fc.boolean(), fc.array(fc.string(), { maxLength: 5 }));
  const key = fc.oneof(fc.constantFrom(...ALL_KEYS), fc.constantFrom(...VALID), fc.string({ maxLength: 12 }));
  const entry = fc.oneof(key, junk);
  const rawJson = fc.oneof(
    fc.array(entry, { maxLength: 400 }).map((a) => json({ phrases: a })),
    fc.array(entry, { maxLength: 400 }).map((a) => json(a)),
    fc.jsonValue().map((v) => json(v)),
    fc.string(),
    fc.string().map((s) => `{"phrases": ${s}`),
  );

  const check = (r: { keys: string[]; source: string }) => {
    expect(r.keys.length).toBeLessThanOrEqual(SUGGEST_MAX);
    expect(new Set(r.keys).size).toBe(r.keys.length);
    for (const k of r.keys) expect(VALID).toContain(k);
  };

  it('result has only valid codes, no duplicates, at most 6, and uses rules exactly when nothing valid survives', async () => {
    await fc.assert(
      fc.asyncProperty(rawJson, async (answer) => {
        const r = await suggestWithModel(fake(answer), ALERT, RULES);
        check(r);
        const survivors = sanitizeKeys(parseAnswer(answer));
        if (survivors.length) expect(r).toEqual({ keys: survivors, source: 'ai' });
        else expect(r).toEqual({ keys: RULES, source: 'rules', reason: 'empty' });
      }),
      { numRuns: 300 },
    );
  });

  it('sanitizeKeys is total and bounded for any value', () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        const keys = sanitizeKeys(v);
        check({ keys, source: 'ai' });
      }),
      { numRuns: 500 },
    );
  });

  it('every key of a valid answer survives in order (up to 6) when it is valid and unique', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.constantFrom(...VALID), { maxLength: 12 }), (keys) => {
        expect(sanitizeKeys({ phrases: keys })).toEqual(keys.slice(0, SUGGEST_MAX));
      }),
    );
  });
});
