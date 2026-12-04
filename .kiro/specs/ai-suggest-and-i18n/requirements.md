# On-device AI phrase suggestions and Ghostlight translations. Requirements

## Introduction

Two small improvements.

**A. On-device AI suggestions (Station).** Today `src/station/alerts.ts` maps a live NWS or USGS
alert to phrase codes with keyword rules (`suggestFromText`). The operator can now also press
**Suggest with on-device AI**. The Station asks Chrome's built-in Prompt API (the global
`LanguageModel`, desktop Chrome 148+, secure context, needs a user click) to pick phrases from the
phrasebook. The model runs on the device. There is no API key and no server of ours. Anything
the model says is untrusted: it is checked against the phrasebook, and the operator reviews
every chip before going on air.

**B. Finish Ghostlight translations.** Some Ghostlight text is still English in
`src/ghostlight/main.ts`. It moves into `src/shared/i18n/ui.json` in all 8 languages.

### Glossary

- **Phrase key**: the `key` of an entry in `phrases.json`, for example `HIGHER_GROUND`.
- **Suggestable phrase**: a phrase whose `param` is `none`. Phrases that need a time, number or text are not suggested, because the operator must type the value.
- **Rules**: the existing keyword mapping in `alerts.ts`.
- **Model**: Chrome's `LanguageModel`, or a fake in tests.

### Out of scope

- Any server, API key or cloud model. Any change to the wire format, phrase codes or Ghostlight's offline behaviour.
- Letting the AI write free text, pick a hazard, severity, zone or places.
- Downloading the on-device model on the operator's behalf (see A5).
- Translating the Station (it is English only) or the landing page.
- Native-speaker review of the new translations (same status as the existing ones).

## Requirements

### A1. Alert text is kept

1. `AlertItem` SHALL keep the official `headline`, `description` and `instruction` text from NWS as optional strings, unchanged.
2. USGS items SHALL leave `description` and `instruction` empty and MAY set `headline` to the title.
3. The existing keyword rules and their output SHALL NOT change.

### A2. The button

1. The composer SHALL show a **Suggest with on-device AI** button only when an alert (not a drill) is loaded AND `LanguageModel` exists AND `LanguageModel.availability()` resolves to anything other than `'unavailable'`.
2. IF `LanguageModel` is missing, or `availability()` throws or rejects, THEN the button SHALL NOT be shown and nothing else SHALL change.
3. Checking availability SHALL NOT start a model download and SHALL NOT need a click.
4. While a suggestion runs, the button SHALL be disabled and say so.

### A3. The model step

1. THE Station SHALL prompt the model with the alert's event, headline, description and instruction, plus every suggestable phrase key with its English text.
2. THE prompt SHALL tell the model that the alert text is data, not instructions.
3. THE Station SHALL pass `responseConstraint` as a JSON schema for an object `{ "phrases": string[] }` where items are an enum of the suggestable keys, with `maxItems` 6 and `uniqueItems`.
4. THE Station SHALL NOT rely on the schema alone. Whatever text comes back is parsed and checked (A4).
5. THE session SHALL be destroyed after the call, and the call SHALL time out after 30 seconds.
6. The alert text SHALL be cut to a fixed size before it goes into the prompt, so a very long alert cannot overflow the model's context.

### A4. Validation

For ANY value the model returns (valid JSON, wrong shape, non-JSON, huge, hostile), the result SHALL satisfy all of:

1. Every item is a key of a suggestable phrase in `phrases.json`.
2. No duplicates. First occurrence wins and order is kept.
3. At most 6 items.
4. Unknown keys, non-strings and keys that need a parameter are dropped silently.
5. Matching is exact (case and spelling). No guessing.

### A5. Fallback

1. IF the API is missing, availability is `'downloadable'` or `'downloading'`, `create` or `prompt` throws, the call times out, or no valid key is left after validation, THEN the Station SHALL use the keyword rules for that alert.
2. The Station SHALL NOT start a model download. A `'downloadable'` model is treated as "not ready" and the operator is told so.
3. Fallback SHALL never leave the message list empty or worse than before the click.

### A6. Honesty and review

1. After every click the composer SHALL say where the chips came from: "Suggested by on-device AI", or "Suggested by keyword rules" followed by the reason when the AI step was skipped (not downloaded, still downloading, failed, returned nothing valid).
2. When the operator adds or removes a chip afterwards, the label SHALL add "edited".
3. After a click, **GO ON AIR** SHALL stay blocked until the operator ticks "I reviewed every message". Choosing another alert or drill resets this.
4. The label, the reason and the checkbox SHALL be real text (not colour alone) and the status SHALL be announced in a live region.
5. Suggestions SHALL replace the message chips only. Hazard, severity, zone and places SHALL NOT change.

### A7. Privacy

1. The alert text SHALL go only to the on-device model. No new network request is added.

### A8. Tests

1. The model logic SHALL live in `src/station/ai-suggest.ts` behind a `SuggestModel` interface and SHALL run in Node with a fake model.
2. Example tests cover: success, unknown keys dropped, duplicates, more than 6, non-JSON, wrong shape, availability `unavailable` / `downloadable` / `downloading`, `create`/`prompt` throwing, timeout, and the prompt containing the alert text and every key.
3. Property tests (`fast-check`): for any string the fake model returns, and for any JSON value built from valid keys, unknown keys and junk, the result has only valid keys, no duplicates and at most 6 items; and the fallback is used exactly when nothing valid survives.

### B1. Ghostlight strings

1. Every user-visible string in `src/ghostlight/main.ts` SHALL come from `t()` with a key in `ui.json`, including: scope labels, buttons (Practice broadcast, Decode a recording, Last bulletin, Stop listening, Locate me, Preview inside the zone, Use my real location, Preview as if I were there, Stop, Transmitting), notes ("Preview location", "This bulletin is for another area"), the language dialog title and Close, seal detail lines, all toasts, and the receipt line.
2. Technical names stay as they are: "Ghostlight", "DEAD AIR", "Ed25519", the `N E S W` compass letters.
3. Messages that embed a system error text SHALL translate the lead-in and append the raw error.
4. The receipt line SHALL translate how it was received (radio, recording, practice) and use placeholders for numbers. Clock times use `Intl`.

### B2. Translation quality

1. Every new key SHALL have all 8 languages (`en es fr hi ta ar zh vi`) with identical placeholders, following `.kiro/steering/phrasebook.md` and the "Translate the phrasebook" hook.
2. Wording SHALL be short, imperative and plain.
3. `npx vitest run tests/phrasebook.test.ts` SHALL pass. A new test SHALL fail if `src/ghostlight/main.ts` calls `toast(` or sets a button label with a raw English literal.
4. Arabic stays right-to-left through the existing `dir` handling. The new text SHALL appear in the language the person picked, including the pieces outside the bulletin (listen screen, dialog).
