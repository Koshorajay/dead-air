# AI suggestions and Ghostlight translations. Tasks

Status: all tasks done except 6.2. Deviations: the Prompt API typing and call shapes (`availability`, `create`, `prompt` with `responseConstraint`) come from memory of the public docs, because the docs pages could not be fetched from the sandbox. Echo-panel and collector strings were already translated and were not touched.

Order matters: each task leaves `npm test`, `npm run typecheck` and `npm run build` green.

- [x] 1. Keep the official alert text
  - [x] 1.1 Add `headline`, `description`, `instruction` to `AlertItem`; fill them in `fetchNws` and (headline only) `fetchUsgs`. Rules unchanged. (A1)
- [x] 2. Model module
  - [x] 2.1 `npm`: nothing to install. Add `src/types/language-model.d.ts` with a minimal `LanguageModel` global. (A2)
  - [x] 2.2 Create `src/station/ai-suggest.ts`: interface, `sanitizeKeys`, `parseAnswer`, `responseSchema`, `buildPrompt`, `suggestWithModel`, `aiAvailability`, `chromeModel`. (A3 to A5)
  - [x] 2.3 Create `tests/ai-suggest.test.ts` with the example and fast-check tests. (A8)
- [x] 3. Station UI
  - [x] 3.1 Button, label, reason, review checkbox, live region in the composer; styles in `station.css`. (A2, A6)
  - [x] 3.2 Wire state, click handlers, `toggleAir` gate, reset on alert or drill change. (A5, A6)
- [x] 4. Ghostlight strings
  - [x] 4.1 Add every new key to `ui.json` in 8 languages. Run the phrasebook test. (B2)
  - [x] 4.2 Replace the literals in `src/ghostlight/main.ts` (and the static shell) with `t()`; re-render the shell on language change. (B1)
  - [x] 4.3 Add `tests/ghostlight-i18n.test.ts`. (B2.3)
- [x] 5. Docs
  - [x] 5.1 README: feature list, an "AI suggestions" section with the limits, the translation note. Update `.kiro/steering/structure.md`.
- [x] 6. Verification
  - [x] 6.1 `npm test`, `npm run typecheck`, `npm run build`.
  - [ ] 6.2 (not done: no browser in the sandbox) Render check of Station and Ghostlight in a headless browser if one is available. State plainly what could not be run (real `LanguageModel`, a microphone).
  - [x] 6.3 Re-read the requirements and tick each line against code or a test.
  - [x] 6.4 Branch `feat/ai-suggest-and-i18n`, commit, push, PR against `main` listing what was and was not verified.
