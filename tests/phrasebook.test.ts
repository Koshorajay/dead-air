import { describe, expect, it } from 'vitest';
import uiJson from '../src/shared/i18n/ui.json';
import { HAZARDS, LANG_CODES, PHRASES, PLACE_TYPES, SEVERITIES } from '../src/shared/i18n';
import { hasIcon } from '../src/shared/icons';

describe('phrasebook', () => {
  it('has unique, wire-safe codes and keys', () => {
    const codes = PHRASES.map((p) => p.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(PHRASES.map((p) => p.key)).size).toBe(PHRASES.length);
    codes.forEach((c) => {
      expect(c).toBeGreaterThan(0);
      expect(c).toBeLessThan(0x4000);
    });
  });

  it('translates every phrase into every language, keeping placeholders', () => {
    for (const p of PHRASES) {
      const placeholders = (p.text.en.match(/\{\w+\}/g) ?? []).sort();
      for (const lang of LANG_CODES) {
        const text = p.text[lang];
        expect(text, `${p.key} missing ${lang}`).toBeTruthy();
        expect((text.match(/\{\w+\}/g) ?? []).sort(), `${p.key}/${lang} placeholders`).toEqual(placeholders);
      }
    }
  });

  it('translates hazards, places, severities and UI strings into every language', () => {
    const tables = [...HAZARDS, ...PLACE_TYPES, ...SEVERITIES].map((e) => [e.key, e.text] as const);
    const ui = Object.entries(uiJson as Record<string, Record<string, string>>);
    for (const [key, text] of [...tables, ...ui]) {
      for (const lang of LANG_CODES) expect(text[lang as keyof typeof text], `${key} missing ${lang}`).toBeTruthy();
    }
  });

  it('uses icons that exist', () => {
    for (const e of [...PHRASES, ...HAZARDS, ...PLACE_TYPES]) {
      if (e.icon) expect(hasIcon(e.icon), `${e.key} icon ${e.icon}`).toBe(true);
    }
  });
});
