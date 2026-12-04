---
inclusion: always
---

# Structure

```
index.html / station.html / ghostlight.html   page shells (Vite multi-page)
src/shared/
  bulletin.ts     wire format: encode/decode, limits, versioning
  frames.ts       split a bulletin into frames; reassemble in any order
  seal.ts         Ed25519 sign/verify, trusted issuers
  ggwave.ts       Modem wrapper (encode → samples, samples → payloads)
  audio.ts        build a broadcast clip, WAV export, playback, speech
  echo.ts         Echo check-in packet: encode/decode, quantized location, classifyPayload
  echo-log.ts     collector list: de-dupe by id, summary, JSON export
  echo-collector.ts / echo-tx.ts   route payloads to the log / schedule and build the sound
  geo.ts          distance, bearing, point-in-polygon, polygons
  scenario.ts     drill bulletin built around any location
  icons.ts        Lucide icons as inline SVG (offline)
  i18n/           languages, phrases.json, catalog.json, ui.json
  ui/             dom helpers, radar map, waterfall + static visuals, base.css
src/ghostlight/   receiver app (offline PWA); echo-panel.ts (Check in), collector.ts (Collector mode)
src/station/      broadcaster console (alerts.ts, places.ts, echo.ts, ai-suggest.ts: optional on-device AI phrase picker, validated)
src/landing/      landing page
tests/            vitest suites (codec, frames, seal, phrasebook, acoustic loopback, Echo and AI suggestions with fast-check, Ghostlight i18n guard)
```

Conventions: shared logic is pure and testable in Node; DOM code lives only in the three app
folders and `src/shared/ui`. Keep files small and named after what they do.
