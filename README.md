# DEAD AIR

**When the cell towers go silent, the air still speaks.**

DEAD AIR turns an emergency bulletin (a danger zone, open shelters, and what to do) into about
20 seconds of modem sound. Any radio station, loudspeaker or phone can carry it. **Ghostlight**,
the phone app, decodes it through the microphone, checks the agency's seal, and shows it in the
phone's own language. It tells you if you are inside the danger zone and points a flame toward
the nearest shelter. It needs no internet and no cell signal.

It brings back the 1970s acoustic modem to solve a 2020s problem.

- **Station** (`/station.html`): the broadcaster console.
- **Ghostlight** (`/ghostlight.html`): the receiver. It is an installable PWA that works offline.
- **Landing** (`/`): what it is, a QR code to open Ghostlight on a phone, and a quick-start guide.

> **Live demo:** [Landing](https://koshorajay.github.io/dead-air/) · [Station](https://koshorajay.github.io/dead-air/station.html) · [Ghostlight](https://koshorajay.github.io/dead-air/ghostlight.html) (open it on a phone)
>
> **Demo video:** _add your YouTube link here_

## Try it in 30 seconds

1. Open **Ghostlight** on your phone (scan the QR code on the landing page) and tap **Start listening**.
2. Open the **Station** on a laptop and press **GO ON AIR**.
3. Hold the phone near the laptop speaker. Watch the candles light up, one per piece received.
4. No second device? Tap **Practice broadcast** in Ghostlight. It builds a drill around you, plays it, and decodes it.

## Why

- Access Now recorded **313 government internet shutdowns in 2025**, a new record. Even satellite internet was disrupted 14 times.
- After **Hurricane Helene** (2024), western North Carolina lost cell service for days and local radio became the lifeline. But radio only carries voice. It cannot show you a map of open shelters.
- Emergency alerts already start with a tiny data burst (the EAS "SAME" header), but it only carries alert codes. DEAD AIR carries the map.

## Features

**Station**
- Live feeds: US National Weather Service alerts (with polygons) and USGS earthquakes (M4.5+), plus offline drills.
- Map editor (Leaflet + OpenStreetMap): drag the danger zone and add shelters, water, medical help, charging points, meeting points and danger spots.
- **Suggest real places** near the zone from OpenStreetMap (Overpass API).
- 34 phrases, each sent as a **2-byte code**, with optional time/text parameters.
- **Seal**: sealed (Ed25519), forged (to demo a fake), or unsigned.
- **Preview in 3 languages** of exactly what phones will display.
- Byte/frame/airtime meter, a frame timeline, an ON AIR lamp, a spoken intro and summary for people without the app, and **WAV export** for radio stations.

**Ghostlight**
- Decodes from the microphone, from a recording file, or from a practice broadcast.
- **Candles**: each received frame lights a candle. Missing frames fill in from the next repeat.
- **Seal check offline**: sealed, broken seal, or not sealed.
- **Personal guidance**: "You are inside the danger zone" (GPS works without signal), distance and walking time, and a flame compass to the nearest shelter or water point.
- **8 languages** (English, Español, Français, हिन्दी, தமிழ், العربية, 中文, Tiếng Việt), including right-to-left Arabic, plus **Read aloud**.
- **Offline radar map**: no tiles, just the zone, the places, you and range rings.
- **Pass it on**: replay the exact sealed sound to nearby phones. Copies can't be altered.
- Keeps the last bulletin, so reopening the app offline still shows it.

## How it works

```
Station ──► Bulletin (≈180–230 bytes) ──► Ed25519 seal ──► 52-byte frames ──► ggwave FSK audio ──► any radio
                                                                                                    │
Ghostlight ◄── guidance + translation ◄── seal check ◄── reassemble (any order) ◄── microphone ◄────┘
```

### Wire format (v1, big-endian)

| Field | Size | Notes |
|---|---|---|
| version | u8 | `1` |
| flags | u8 | drill, signed, has next broadcast, severity (2 bits) |
| issuerId, serial | u16, u16 | issuer selects the public key |
| issuedAt | u32 | minutes since 2020-01-01 UTC |
| validMinutes | u16 | |
| hazard | u8 | flood, hurricane, tornado, wildfire, earthquake, … |
| origin | i32 × 2 | lat/lon × 1e5 |
| zone | u8 + n × (i16, i16) | offsets × 1e4° from origin (≈11 m) |
| places | u8 + n × (u8 type+flags, i16, i16, label) | open, pets, accessible, power |
| messages | u8 + n × (u16 kind<<14 \| code, param) | unknown codes still decode |
| nextBroadcast | u16 (optional) | minutes after issuedAt |
| crc16 | u16 | CRC-16/CCITT |
| signature | 64 bytes (optional) | Ed25519 over everything above |

Frames: `0xDA · tag (CRC-16 of the bulletin) · index<<4 | (total-1) · data`.

## Run it

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build
```

The microphone needs HTTPS or localhost. To test with a phone on your Wi-Fi, deploy it (see below) or use an HTTPS tunnel.

## Deploy

The included GitHub Actions workflow (`.github/workflows/deploy.yml`) tests, builds and publishes
`dist/` to GitHub Pages on every push to `main`. In the repository settings, set **Pages → Source → GitHub Actions**.
Any static host also works (Netlify, Vercel, Cloudflare Pages): build with `npm run build` and serve `dist/`.

## Built with Kiro

_Write this section yourself, truthfully, describing what you did in Kiro: the specs you created,
the hooks you ran (see `.kiro/hooks/`), how the steering docs in `.kiro/steering/` shaped
Kiro's output, any MCP servers, and any property-based tests Kiro generated._

## Limitations and safety

- **Not an official alerting system.** It is a hackathon prototype. Every bulletin in the demo is marked as a drill.
- The demo signing key in `src/shared/seal.ts` is **public on purpose** so anyone can try the Station.
  A real agency keeps its secret key offline and ships only its public key in Ghostlight.
- Translations were drafted for the prototype and need review by native speakers before real use.
- Acoustic range depends on the speaker, microphone and noise. Repeating the broadcast (×2 or ×3) fills in missed frames.

## Credits

- [ggwave](https://github.com/ggerganov/ggwave) by Georgi Gerganov: data-over-sound (MIT)
- [@noble/ed25519](https://github.com/paulmillr/noble-ed25519): signatures (MIT)
- [Leaflet](https://leafletjs.com/) and map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- [Lucide](https://lucide.dev/) icons (ISC) · [IBM Plex Mono](https://github.com/IBM/plex) (OFL)
- Alert data: [NWS API](https://www.weather.gov/documentation/services-web-api), [USGS Earthquake feeds](https://earthquake.usgs.gov/earthquakes/feed/)

## License

[MIT](LICENSE)
