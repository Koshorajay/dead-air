# Echo: implementation tasks

Status: all tasks done. Deviations from the plan:
- Id is 24 bits (packet is 15 or 10 bytes).
- 7.1: the Station has its own small microphone code in `src/station/echo.ts`. Ghostlight's microphone code was left untouched instead of extracting `src/shared/ui/listen.ts`, to avoid risk to bulletin listening. Shared helper added: `src/shared/ui/download.ts`.
- 3.2: the loopback test shares one sender and one receiver modem, because creating many ggwave instances in one Node process crashed the WASM module.
- Icons added to `icons.ts`: Minus, Ear, Check. Status icons reuse existing ShieldCheck, Droplet, Soup, BriefcaseMedical, LifeBuoy.
- 8: the end-to-end check ran in headless Chromium without a microphone; see the PR for what was and was not verified.

Order matters: each task leaves `npm test`, `npm run typecheck` and `npm run build` green.
Requirement numbers refer to `requirements.md`.

- [x] 1. Add the dependency and the codec
  - [x] 1.1 `npm i -D fast-check`
  - [x] 1.2 Create `src/shared/echo.ts`: constants, `encodeEcho`, `decodeEcho`, `quantizeLocation`, `newEchoId`, `minutesSince`, `classifyPayload`. Reuse `crc.ts` and `bytes.ts` unchanged. (Req 2)
  - [x] 1.3 Write `tests/echo.test.ts` with the four codec properties and the example tests (exact bytes, lengths 9 and 14, `0xDA` rejected, `parseFrame` returns `null` for Echo). (Req 11.1, 11.2)

- [x] 2. Collector log
  - [x] 2.1 Create `src/shared/echo-log.ts`: `EchoLog`, `summary`, `summaryLine`, `toJSON`/`fromJSON`, `exportEcho`. (Req 4, 7)
  - [x] 2.2 Create `src/shared/echo-collector.ts` with `collectPayload`. (Req 4.2, 4.3)
  - [x] 2.3 Write `tests/echo-log.test.ts` (idempotence, order independence for byte-equal packets, summary vs reference model, size cap, JSON round trip, deterministic export) and `tests/echo-routing.test.ts`. (Req 11.1.4, 11.1.5)

- [x] 3. Transmission helpers
  - [x] 3.1 Create `src/shared/echo-tx.ts`: `echoSchedule`, `buildEchoClip`. (Req 3)
  - [x] 3.2 Write `tests/echo-loopback.test.ts`: Echo packet plus a bulletin frame through noise and `Modem`, both routed correctly; print size and seconds. Confirm the `fast` speed is reliable; otherwise choose `normal`. (Req 11.3)
  - [x] 3.3 Add the `echo.ts` and `echo-tx.ts` paths to the acoustic-regression hook patterns.

- [x] 4. UI strings, all 8 languages
  - [x] 4.1 Add every `echo_*` key from design.md to `src/shared/i18n/ui.json` in en, es, fr, hi, ta, ar, zh, vi. Same placeholders. Short, imperative, everyday words. (Req 8.1)
  - [x] 4.2 Run `npx vitest run tests/phrasebook.test.ts`.
  - [x] 4.3 Check that Lucide icons `ShieldCheck`, `Droplets`, `Utensils`, `HeartPulse`, `LifeBuoy` exist in `src/shared/icons.ts` (`hasIcon`); add imports where missing.

- [x] 5. Ghostlight Check in panel
  - [x] 5.1 Create `src/ghostlight/echo-panel.ts`: radiogroup, household stepper, location switch, "what you will send" text, privacy line, states, `aria-live`, Cancel, Send again. (Req 1, 3, 8)
  - [x] 5.2 Mount it from `showBulletin` in `src/ghostlight/main.ts` with a small context object. Pause and resume listening around sending. Keep per-bulletin id in `localStorage`. (Req 3.4, 3.6, 3.7)
  - [x] 5.3 Add styles to `ghostlight.css`: 44 px targets, visible focus, AA contrast, no motion outside `prefers-reduced-motion` rules, RTL-safe layout (logical properties).
  - [x] 5.4 Confirm Ghostlight makes no network request for Echo. (Req 1.9)
  - [x] 5.5 Run the Accessibility review hook checks by hand: contrast, colour never alone, reduced motion, RTL, live regions. Test in Arabic.

- [x] 6. Collector mode in Ghostlight
  - [x] 6.1 Create `src/ghostlight/collector.ts`: switch, live summary, Export JSON, Clear list with confirm, `localStorage` persistence (max one write per second). (Req 4)
  - [x] 6.2 In the receive callback in `main.ts`, route non-frame payloads to `collectPayload` only while Collector mode is on. Do not change bulletin handling. (Req 4.2, 10.4)
  - [x] 6.3 Confirm the PWA precache includes the new files (`npm run build`, inspect the generated precache list).

- [x] 7. Station: collector, map, summary, export
  - [x] 7.1 If no shared helper exists, extract microphone listening from `ghostlight/main.ts` into `src/shared/ui/listen.ts` with no behaviour change, and use it in both apps. Run all existing tests. (Req 5.2)
  - [x] 7.2 Create `src/station/echo.ts`: listen switch, pause while ON AIR, permission-denied message, summary, status filter, live region. (Req 5, 6.4 to 6.8)
  - [x] 7.3 Map layer with status-coloured, status-shaped markers, text titles and popups, 1,000-marker cap with message. (Req 6.1 to 6.3, 6.9)
  - [x] 7.4 Export JSON download using `exportEcho`. (Req 7)
  - [x] 7.5 Panel markup in `station.html` and styles in `station.css`. Meet the accessibility steering (targets, contrast, never colour alone).

- [x] 8. End-to-end manual check (two devices or two tabs, no network)
  - [x] 8.1 Station sends a drill; Ghostlight A decodes it, checks in "Need water, 3 people" with location.
  - [x] 8.2 Station (listening) shows one marker and "1 Need water". Send again: still 1, "heard 2 times".
  - [x] 8.3 Change to Safe from the same phone: marker updates, count moves to Safe.
  - [x] 8.4 Ghostlight B in Collector mode hears the same check-in; Export JSON from both; compare.
  - [x] 8.5 Turn the network off and repeat. Reload; the list is still there.
  - [x] 8.6 Report what was and was not verified (the sandbox has no microphone).

- [x] 9. Steering, hooks and docs
  - [x] 9.1 Add `echo.ts`, `echo-log.ts`, `echo-collector.ts` to the `fileMatchPattern` in `.kiro/steering/security.md` and to the wire-format-guard hook patterns, with a line: "Echo packets are unauthenticated; never show them with seal visuals."
  - [x] 9.2 Update `.kiro/steering/structure.md` (new files) and `product.md` (Echo is one-way-plus, still offline, still no personal data).
  - [x] 9.3 README: add an Echo section, the packet table from design.md, the limits (unauthenticated, id collisions, audible, counts are a lower bound), and the JSON export format. Update the feature lists.

- [x] 10. Final verification
  - [x] 10.1 `npm test`, `npm run typecheck`, `npm run build` all pass.
  - [x] 10.2 Re-read the requirements and tick each acceptance line against the code or a test.
  - [x] 10.3 Report: packet sizes, seconds of audio, test counts, and anything not verified.
