import phrasesJson from './phrases.json';
import catalogJson from './catalog.json';
import uiJson from './ui.json';
import type { Lang } from './languages';

export * from './languages';

export type ParamKind = 'none' | 'time' | 'number' | 'text';
export type Tone = 'danger' | 'action' | 'info';

export interface PhraseDef {
  /** Stable wire code. Never reuse or renumber: old phones must keep understanding old bulletins. */
  code: number;
  key: string;
  param: ParamKind;
  icon: string;
  tone: Tone;
  text: Record<Lang, string>;
}

export interface CatalogEntry {
  code: number;
  key: string;
  icon?: string;
  text: Record<Lang, string>;
}

export const PHRASES = phrasesJson as PhraseDef[];
export const HAZARDS = catalogJson.hazards as CatalogEntry[];
export const PLACE_TYPES = catalogJson.places as CatalogEntry[];
export const SEVERITIES = catalogJson.severity as CatalogEntry[];

export type UiKey = keyof typeof uiJson;
const UI = uiJson as Record<UiKey, Record<Lang, string>>;

const phraseByCode = new Map(PHRASES.map((p) => [p.code, p]));
export const phraseDef = (code: number): PhraseDef | undefined => phraseByCode.get(code);
export const phraseByKey = (key: string): PhraseDef | undefined => PHRASES.find((p) => p.key === key);

export const HAZARD = Object.fromEntries(HAZARDS.map((h) => [h.key, h.code])) as Record<string, number>;
export const PLACE = Object.fromEntries(PLACE_TYPES.map((p) => [p.key, p.code])) as Record<string, number>;

export function fill(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, k: string) => (k in vars ? String(vars[k]) : whole));
}

export function t(key: UiKey, lang: Lang, vars?: Record<string, string | number>): string {
  const entry = UI[key];
  return fill(entry?.[lang] ?? entry?.en ?? key, vars);
}

function lookup(list: CatalogEntry[], code: number, lang: Lang): string {
  const e = list.find((x) => x.code === code) ?? list[0];
  return e.text[lang] ?? e.text.en;
}

export const hazardName = (code: number, lang: Lang) => lookup(HAZARDS, code, lang);
export const placeTypeName = (code: number, lang: Lang) => lookup(PLACE_TYPES, code, lang);
export const severityName = (code: number, lang: Lang) => lookup(SEVERITIES, code, lang);
export const hazardIcon = (code: number) => (HAZARDS.find((h) => h.code === code) ?? HAZARDS[0]).icon ?? 'TriangleExclamationPoint';
export const placeIcon = (code: number) => (PLACE_TYPES.find((p) => p.code === code) ?? PLACE_TYPES[0]).icon ?? 'MapPin';

export function formatTime(ms: number, lang: Lang): string {
  return new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(ms);
}

export function formatAgo(ms: number, now: number, lang: Lang): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const minutes = Math.round((ms - now) / 60000);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return rtf.format(hours, 'hour');
  return rtf.format(Math.round(hours / 24), 'day');
}

export interface MessageLike {
  code: number;
  param?: number | string;
  kind?: ParamKind;
}

/** Render a phrase code in a language. Unknown codes (from a newer phrasebook) still render as a notice. */
export function messageText(msg: MessageLike, lang: Lang): string {
  const def = phraseDef(msg.code);
  const kind = def?.param ?? msg.kind ?? 'none';
  const vars: Record<string, string> = {};
  if (kind === 'time' && typeof msg.param === 'number') vars.time = formatTime(msg.param, lang);
  if (kind === 'text' && msg.param !== undefined) vars.text = String(msg.param);
  if (kind === 'number' && msg.param !== undefined) vars.n = String(msg.param);
  if (!def) {
    const extra = vars.time ?? vars.text ?? vars.n;
    return extra ? `${t('notice', lang)}: ${extra}` : t('notice', lang);
  }
  return fill(def.text[lang] ?? def.text.en, vars);
}
