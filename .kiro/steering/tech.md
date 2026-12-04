---
inclusion: always
---

# Tech

- **Stack:** Vite + TypeScript (strict), vanilla DOM (no framework), Vitest. Node 22.
- **Data over sound:** `ggwave` (FSK + Reed-Solomon), audible protocols only. Max 140 bytes per
  transmission; we use 52-byte frames (4-byte header + 48 data bytes).
- **Seal:** `@noble/ed25519`, async API (WebCrypto). Issuer public keys are bundled in
  `src/shared/seal.ts`. The demo secret key is public on purpose and must stay labelled as demo.
- **Station only:** Leaflet + OpenStreetMap tiles, NWS alerts API, USGS feed, Overpass API.
- **PWA:** `vite-plugin-pwa` precaches everything so Ghostlight works offline.

## Commands
- `npm run dev` — dev server (pages: `/`, `/station.html`, `/ghostlight.html`)
- `npm test` — unit, seal, frame, property-based (`tests/core.pbt.test.ts`, `tests/core.regressions.test.ts`) and full acoustic loopback tests
- `FC_RUNS=20 npm test` — run every property 20 times longer; `FC_SEED=<n>` replays a failing run
- `npm run typecheck` · `npm run build`

## Constraints
- Byte budget matters: every byte is ~70 ms of airtime. Prefer codes and offsets over text. A bulletin is at most 768 bytes (16 frames of 48), signature included.
- The wire format is versioned (`BULLETIN_VERSION`). Any layout change bumps the version and
  keeps old phones safe (they must reject unknown versions cleanly, never misread them). A change that only
  rejects more input does not bump it. Layout, limits and threat model: `.kiro/specs/core-verification/design.md`.
- Every shrunk counterexample from a property becomes a named test in `tests/core.regressions.test.ts`.
- Phrase codes are append-only. Never renumber or reuse a code.
- Audio callbacks must stay allocation-light; decode on 1024-sample chunks.
