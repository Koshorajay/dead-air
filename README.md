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

We used **Kiro Web** (app.kiro.dev) connected to this GitHub repo. Every Kiro change came in as its own branch and pull request, which we reviewed, tested and merged. Everything Kiro produced is in `.kiro/`.

### Steering: the rules, written once

Six steering docs in `.kiro/steering/` tell Kiro how this project works before it touches anything:

- `product.md`: Ghostlight never uses the network; meaning travels as phrase codes, not text; calm screens; drills always labelled; Echo is anonymous.
- `tech.md`: byte budgets (every byte is about 70 ms of airtime), versioned wire format, append-only phrase codes.
- `security.md` (applies to the wire-format files): treat every received byte as hostile; seal states can never be upgraded in the UI; Echo packets are unverified.
- `phrasebook.md` (applies to `src/shared/i18n/`): every string in all 8 languages, identical placeholders, never renumber a code.
- `accessibility.md` (applies to the UI folders): contrast, reduced motion, 44 px targets, right-to-left Arabic.
- `structure.md`: where code lives.

Because the rules were in steering, we never had to repeat them in prompts. Kiro's work followed them: offline-only receiver code, translations in all 8 languages, "unverified" labels on check-ins. Kiro also extended `product.md` and `security.md` itself when it added Echo.

### Spec-driven development: three specs

Each feature started as a short paragraph and became a Kiro spec (requirements in EARS form, a design doc and a task list) before any code was written:

1. **`specs/echo`: two-way check-ins over sound.** 77 requirement statements and a 47-task plan. Kiro designed the packet (magic byte, status, household size, optional location rounded to about 110 m, random ID, CRC-16; 10 or 15 bytes, about 2 s of audio), the collector, the Station map layer and the UI. While writing the design it raised a question we had missed: a 16-bit random ID collides about 50% of the time with 300 phones. We changed it to 24 bits in the spec, before any code existed.
2. **`specs/ai-suggest-and-i18n`: on-device AI phrase suggestions and full translation.** The Station can ask Chrome's built-in model (the Prompt API, on-device, no key, no server) to pick phrase codes for a live alert. The answer is limited by a JSON schema, checked against the phrasebook, and falls back to keyword rules. The UI always says where suggestions came from, and GO ON AIR is blocked until the operator ticks "I reviewed every message". The same spec moved 42 more Ghostlight strings into all 8 languages.
3. **`specs/core-verification`: wire format v1 and verification of the core.** Kiro wrote EARS requirements and a design describing the bulletin format, framing, seal and geo helpers exactly as built, with byte layout, limits, versioning rules and a threat model (hostile bytes, forged seals, colliding frame tags). Then it hardened the code with property-based tests, which found **12 real bugs**, all fixed without changing the byte layout (so old and new phones still understand each other). The most important:
   - **Unsigned bulletins all shared frame tag 0.** The tag was the CRC-16 of bytes that end with their own CRC-16, and that is always zero. Two unsigned bulletins overwrote each other's frames, and Ghostlight treated a new one as "the same bulletin". Kiro made reassembly verify the bytes, not just the tag, and gave each bulletin a separate identity.
   - **Danger-zone checks ignored the antimeridian:** "outside the zone, 40,075 km" while standing inside a zone that crosses ±180°.
   - **The encoder silently changed values** (severity 4 became 1, out-of-range times were clamped), so the broadcast could say something other than what the operator composed. It now refuses with a clear error.
   - **Text could change under a valid seal** (invalid UTF-8, lone surrogates, a dropped leading U+FEFF), and **hostile bytes could decode to impossible coordinates** such as latitude 257°.
   - A bulletin with every list full encoded fine, then failed only after signing, because it needed more than 16 frames; pasting very long text froze the Station (quadratic truncation).

   Kiro also caught its own mistakes: two of its first fixes were wrong and the properties failed them (both are kept as regression tests). And one property was vacuous, because the generator never produced lone surrogates; Kiro rewrote the generator, and the property then found bug 12.

Spec-first was the biggest change from vibe coding. Design mistakes surfaced in a document where fixing them was free: the ID size, the crowd-collision backoff, "counts are a lower bound". When the code arrived it matched a plan we had already agreed on, and each pull request listed what Kiro had verified and what it could not (for example, its sandbox had no microphone).

### Property-based testing

Kiro added fast-check properties wherever a few hand-picked examples would not be enough:

- **Echo packets:** encode then decode returns the same packet; *every* single corrupted byte is rejected; random bytes only ever give a valid packet or a `DecodeError`; hearing the same check-in twice still counts once; the collector matches an independent reference model.
- **AI suggestions:** whatever the model returns (random strings, junk JSON, 400-item arrays), the result contains only valid phrase codes, has no duplicates and at most 6 items, and falls back to the rules exactly when nothing valid survives.
- **Core wire format (38 properties):** random bulletins anywhere on Earth, including across the antimeridian, round-trip within tolerance (checked against an independent reference model) or are rejected with a clear error, never silently wrong; frames reassemble in any order with duplicates and never mix two bulletins; random, truncated or re-checksummed bytes only ever decode or fail cleanly within 250 ms; **every one of the 1,832 bits** of a sealed demo bulletin, when flipped, stops it being "sealed"; any other key or issuer gives "broken"; memory stays bounded under a flood of frames.

The suite went from 23 example tests to **135 tests**, including 29 named regression tests, one for each counterexample the properties found. Every property also passes at 20× its normal number of cases and with other random seeds.

### Agent hooks

Four hooks in `.kiro/hooks/` define the checks we care about. In the Kiro IDE they run on file save; in Kiro Web, Kiro ran the same checks as part of its spec tasks.

- **Translate the phrasebook:** when a phrase or UI string changes, fill in every missing language with the same placeholders, then run the phrasebook test.
- **Guard the wire format:** when the bulletin, frame, seal or Echo code changes, run the codec tests, and bump the format version and docs if the byte layout changed.
- **Acoustic regression test:** when the modem, audio or framing code changes, play a sealed bulletin and an Echo packet through simulated noise and confirm they still decode.
- **Accessibility review:** when Ghostlight UI changes, check it against the accessibility and product steering.

Kiro updated the hook file patterns as it added Echo and the core specs, and followed the same checks during its tasks.

### Review loop

Kiro opened each pull request with a "verified / not verified" list. We pulled every branch, ran the tests and build, and tried the feature in a browser. When we found something, for example status text showing twice in the Check in panel, we asked Kiro in the same session, it pushed a fix to the same pull request, and we merged.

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
