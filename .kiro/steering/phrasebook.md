---
inclusion: fileMatch
fileMatchPattern: "src/shared/i18n/**"
---

# Phrasebook rules

- Every entry in `phrases.json`, `catalog.json` and `ui.json` must have **every** language listed
  in `src/shared/i18n/languages.ts`.
- Keep placeholders (`{time}`, `{text}`, `{n}`, `{dist}`, `{place}`, …) identical in every language.
- New phrases get the next unused `code`. Codes are permanent: never renumber, never reuse.
- `param` is one of `none | time | number | text`. Time params render with `Intl`, so do not write
  clock times into translations.
- Write emergency-grade translations: short, imperative, everyday words, no idioms. When unsure,
  prefer the wording used by national emergency agencies in that language.
- After editing, run `npx vitest run tests/phrasebook.test.ts`.
