import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import uiJson from '../src/shared/i18n/ui.json';

const dir = new URL('../src/ghostlight/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
const read = (f: string) => readFileSync(new URL(f, dir), 'utf8');

describe('Ghostlight strings', () => {
  it('every t(key) used in src/ghostlight exists in ui.json', () => {
    const keys = new Set(Object.keys(uiJson));
    const missing: string[] = [];
    for (const f of files) {
      for (const m of read(f).matchAll(/\bt\(\s*'([a-z0-9_]+)'/g)) if (!keys.has(m[1])) missing.push(`${f}: ${m[1]}`);
      for (const m of read(f).matchAll(/'((?:gl|toast|echo)_[a-z0-9_]+)'/g)) if (!keys.has(m[1]) && !/^echo_(?:status|state)/.test(m[1])) missing.push(`${f}: ${m[1]}`);
    }
    expect(missing).toEqual([]);
  });

  it('toast() in main.ts never takes an English literal', () => {
    const bad = [...read('main.ts').matchAll(/\btoast\(\s*(['"`])/g)].map((m) => m.index);
    expect(bad, 'toast(...) must use t(...)').toEqual([]);
  });

  it('main.ts has no English words inside button, label or heading templates', () => {
    const src = read('main.ts').replace(/\/\/.*$/gm, '');
    // `>Word word<` or `</icon> Word` right before a closing tag, outside of ${...}
    const hits = [...src.matchAll(/(?:<\/svg>|\}|>)\s*([A-Z][a-z]+(?: [a-z]+)*)\s*<\/(?:button|h1|h2|h3|span|small|p)>/g)].map((m) => m[1]);
    expect(hits).toEqual([]);
  });
});
