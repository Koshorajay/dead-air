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
- **Echo**: the way back. After a bulletin, a person taps *Safe*, *Need water*, *Need food*, *Need medical help* or *Need rescue* and a household size, and Ghostlight plays a tiny sound packet. A volunteer phone or the Station listens and collects them.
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
- **Suggest phrases for a live alert**: keyword rules by default, and an optional **Suggest with on-device AI** button (see below).
- 34 phrases, each sent as a **2-byte code**, with optional time/text parameters.
- **Seal**: sealed (Ed25519), forged (to demo a fake), or unsigned.
- **Preview in 3 languages** of exactly what phones will display.
- Byte/frame/airtime meter, a frame timeline, an ON AIR lamp, a spoken intro and summary for people without the app, and **WAV export** for radio stations.

**Ghostlight**
- Decodes from the microphone, from a recording file, or from a practice broadcast.
- **Candles**: each received frame lights a candle. Missing frames fill in from the next repeat.
- **Seal check offline**: sealed, broken seal, or not sealed.
- **Personal guidance**: "You are inside the danger zone" (GPS works without signal), distance and walking time, and a flame compass to the nearest shelter or water point.
- **8 languages** (English, Español, Français, हिन्दी, தமிழ், العربية, 中文, Tiếng Việt), including right-to-left Arabic, plus **Read aloud**. Every screen, button, toast and the receipt line follows the chosen language.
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

## Echo: two-way check-ins

Ghostlight's **Check in** panel appears under each bulletin. It sends one status, a household size
(1 to 15) and, only if the person turns it on, a location rounded to about 110 m. No name, no
device id, no network. The packet is played twice, after random waits, so phones in a crowd
collide less.

**Collectors** hear the packets and keep a list: a volunteer's Ghostlight (switch on *Collect check-ins*)
or the Station (*Listen for check-ins*). Bulletin frames are ignored. Check-ins are de-duplicated by
their anonymous id. The Station draws them on the map (colour **and** shape per status), shows a
summary such as "Need rescue: 1, Need water: 3, Safe: 12", and exports JSON.

### Echo packet (v1, big-endian)

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | u8 | magic | `0xEC` (bulletin frames use `0xDA`) |
| 1 | u8 | version · flags | high nibble `1`; bit 0 has location, bit 1 drill, bits 2 to 3 reserved (0) |
| 2 | u8 | status · household | bit 7 reserved (0); bits 6 to 4 status (0 safe, 1 water, 2 food, 3 medical, 4 rescue); bits 3 to 0 household − 1 |
| 3 | u24 | id | random, anonymous, new for each bulletin |
| 6 | u16 | minutes since bulletin | saturates at 65535 |
| 8 | 5 bytes | location | only if flag bit 0: lat (18 bits), lon (19 bits), 3 zero bits, in 0.001° steps |
| last | u16 | CRC-16/CCITT | over every earlier byte |

15 bytes with a location, 10 without: about 2 s of sound per send. The CRC catches every
single-byte corruption. The decoder throws `DecodeError` and nothing else on any other input.

### Limits

- **Not authenticated.** Anyone can make an Echo packet. Collectors label check-ins "unverified, heard by sound".
- **Counts are a lower bound.** Overlapping sounds are lost. Random waits and the second send reduce this but do not remove it.
- **The sound is audible** to anyone nearby. The panel says so before sending.
- **Id collisions** are rare (24-bit id: about 0.3% for 300 phones). Two phones with the same id count as one person; a changed answer from the same id replaces the old one.
- Collected lists stay on the device (local storage). The only way out is *Export JSON*:
  `{ format: "dead-air-echo", version: 1, exportedAt, summary, checkIns: [{ id, status, household, lat, lon, drill, minutesSinceBulletin, firstHeardAt, lastHeardAt, heard }] }`.

## On-device AI phrase suggestions (Station)

When you load a live NWS alert, the Station picks phrases with keyword rules (`suggestFromText`).
If your browser has Chrome's built-in [Prompt API](https://developer.mozilla.org/en-US/docs/Web/API/LanguageModel)
(the global `LanguageModel`, desktop Chrome 148+, secure context, model already downloaded), a
**Suggest with on-device AI** button appears under *What people should do*.

- The model gets the alert's headline, description and instruction plus the phrasebook keys and English texts. It runs on your device. There is no API key and no server of ours.
- It must answer with a JSON list of at most 6 phrase keys (`responseConstraint`). The Station then checks every key against `phrases.json`, drops unknown, repeated and parameter-needing keys, and replaces only the message chips.
- If the API is missing, the model is not downloaded or still downloading, the call fails or times out (30 s), or nothing valid comes back, the keyword rules are used instead. The Station never starts a model download.
- The composer always says where the chips came from ("Suggested by on-device AI" or "Suggested by keyword rules" with the reason), adds "edited" if you change them, and keeps **GO ON AIR** blocked until you tick "I reviewed every message".
- The official alert text is kept on `AlertItem` (`headline`, `description`, `instruction`). Alert text is treated as data, not instructions. The model can only choose from the phrasebook, so injected text cannot add new wording.

The logic is in `src/station/ai-suggest.ts` behind a small `SuggestModel` interface. Tests (`tests/ai-suggest.test.ts`) use a fake model and `fast-check`: for any model answer the result has only valid phrase keys, no duplicates, and at most 6.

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

The Echo codec and log have property-based tests (`fast-check`) in `tests/echo*.test.ts`. The AI suggestion validation has them in `tests/ai-suggest.test.ts`. `tests/ghostlight-i18n.test.ts` fails if a Ghostlight toast uses a hard-coded English string or a `t()` key is missing.

```bash
npm run build
```

The microphone needs HTTPS or localhost. To test with a phone on your Wi-Fi, deploy it (see below) or use an HTTPS tunnel.

## Core verification

The bulletin format, the frames, the seal and the geo helpers have a written spec and property-based
tests. Spec: `.kiro/specs/core-verification/` (requirements in EARS form, byte layout, limits,
versioning rules, threat model, and the list of bugs the tests found).

```bash
npm test                                                  # includes the properties
FC_RUNS=20 npx vitest run tests/core.pbt.test.ts          # 20 times more cases
FC_SEED=123 npx vitest run tests/core.pbt.test.ts         # replay a failing run
```

What the tests check (`tests/core.pbt.test.ts`, with generators and a reference model in `tests/core-arb.ts`):

- A random valid bulletin (zones up to 24 points anywhere on Earth, including across ±180° and at the poles, up to 12 places, 12 messages with every parameter kind, Unicode text) round-trips within 5e-5° and 30 s, or the encoder throws `BulletinError`. It never changes a value silently.
- Frames from any bulletin reassemble to the exact bytes in any order with duplicates, stay incomplete while one is missing, and two interleaved bulletins never mix.
- `decodeBulletin`, `parseFrame` and the reassembler return a value or throw `DecodeError` on any bytes. They do not hang.
- Flipping any single bit of a sealed bulletin never gives `sealed`; any other key, or an unknown issuer, gives `broken`.
- `pointInPolygon` agrees with `distanceToPolygon === 0`, also across ±180°. `centroid` handles the antimeridian. `bearing` is in [0, 360).

Every counterexample the properties found is a named test in `tests/core.regressions.test.ts`.

What this does **not** cover: the audio layer beyond the existing loopback tests, real microphones and speakers, the UI, key management (the demo key is public), freshness of a sealed bulletin (a recording replays until it expires), and the 16-bit frame tag, which is weak: every unsigned bulletin has tag 0, so the reassembler tolerates collisions but a later frame version should carry a longer tag.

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
- Translations were drafted for the prototype and need review by native speakers before real use. The AI step is untested against a real Chrome model so far; treat its suggestions as a draft that a person must check.
- Acoustic range depends on the speaker, microphone and noise. Repeating the broadcast (×2 or ×3) fills in missed frames.

## Credits

- [ggwave](https://github.com/ggerganov/ggwave) by Georgi Gerganov: data-over-sound (MIT)
- [@noble/ed25519](https://github.com/paulmillr/noble-ed25519): signatures (MIT)
- [Leaflet](https://leafletjs.com/) and map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors
- [Lucide](https://lucide.dev/) icons (ISC) · [IBM Plex Mono](https://github.com/IBM/plex) (OFL)
- Alert data: [NWS API](https://www.weather.gov/documentation/services-web-api), [USGS Earthquake feeds](https://earthquake.usgs.gov/earthquakes/feed/)

## License

[MIT](LICENSE)
