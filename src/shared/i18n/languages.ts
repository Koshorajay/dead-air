// Languages every phone can show a bulletin in. Adding one here means adding it to
// phrases.json, catalog.json and ui.json too (the phrasebook tests check this).
export const LANGUAGES = [
  { code: 'en', name: 'English', dir: 'ltr', tts: 'en-US' },
  { code: 'es', name: 'Español', dir: 'ltr', tts: 'es-ES' },
  { code: 'fr', name: 'Français', dir: 'ltr', tts: 'fr-FR' },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr', tts: 'hi-IN' },
  { code: 'ta', name: 'தமிழ்', dir: 'ltr', tts: 'ta-IN' },
  { code: 'ar', name: 'العربية', dir: 'rtl', tts: 'ar-SA' },
  { code: 'zh', name: '中文', dir: 'ltr', tts: 'zh-CN' },
  { code: 'vi', name: 'Tiếng Việt', dir: 'ltr', tts: 'vi-VN' },
] as const;

export type Lang = (typeof LANGUAGES)[number]['code'];
export const LANG_CODES = LANGUAGES.map((l) => l.code) as Lang[];

export function isLang(x: string): x is Lang {
  return (LANG_CODES as string[]).includes(x);
}

/** Best match for the device language, falling back to English. */
export function detectLang(preferred: readonly string[] = typeof navigator !== 'undefined' ? navigator.languages : []): Lang {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0];
    if (isLang(base)) return base;
  }
  return 'en';
}

export function langInfo(code: Lang) {
  return LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];
}
