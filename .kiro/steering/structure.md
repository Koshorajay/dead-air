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
  geo.ts          distance, bearing, point-in-polygon, polygons
  scenario.ts     drill bulletin built around any location
  icons.ts        Lucide icons as inline SVG (offline)
  i18n/           languages, phrases.json, catalog.json, ui.json
  ui/             dom helpers, radar map, waterfall + static visuals, base.css
src/ghostlight/   receiver app (offline PWA)
src/station/      broadcaster console (alerts.ts, places.ts)
src/landing/      landing page
tests/            vitest suites (codec, frames, seal, phrasebook, acoustic loopback)
```

Conventions: shared logic is pure and testable in Node; DOM code lives only in the three app
folders and `src/shared/ui`. Keep files small and named after what they do.
