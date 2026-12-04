# Echo: design

## Overview

```
Ghostlight (sender)                                         Collector (Ghostlight or Station)
 bulletin shown ─► Check in panel ─► encodeEcho() ─► Modem.encode ─► speaker ~~~~ air ~~~~ microphone
   (status, household, [GPS])         15 or 10 bytes     x2, random delays            │
                                                                             Modem.decode
                                                                                     │
                                                                           routePayload(bytes)
                                                                     0xDA ► Reassembler (bulletin)
                                                                     0xEC ► decodeEcho ► EchoLog.add
                                                                     other ► dropped
                                                                                     │
                                         Station map markers ◄── summary ◄── EchoLog (dedupe by id)
                                                                                     └► exportEcho() JSON
```

The codec and the log are pure TypeScript in `src/shared/` and run in Node. DOM code stays in
`src/ghostlight`, `src/station` and `src/shared/ui`, as `structure.md` requires.

## Packet format (v1, big-endian)

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | u8 | magic | `0xEC`. Bulletin frames use `0xDA`. |
| 1 | u8 | version and flags | high nibble = version (`1`). Bit 0 = has location. Bit 1 = drill. Bits 2 and 3 reserved, must be 0. |
| 2 | u8 | status and household | bit 7 reserved, must be 0. Bits 6 to 4 = status (0 to 4). Bits 3 to 0 = household − 1 (0 to 14). |
| 3 | u24 | id | random, anonymous |
| 6 | u16 | minutes since bulletin | saturates at 65535 |
| 8 | 5 bytes | location (only if flag bit 0) | 40 bits: lat (18 bits) · lon (19 bits) · 3 zero bits |
| 8 or 13 | u16 | crc16 | CRC-16/CCITT-FALSE (existing `crc16`) over all earlier bytes |

Size: **15 bytes** with location, **10 bytes** without. At the `fast` ggwave protocol that is
roughly 1 to 2 seconds of audio per transmission (to be measured in the loopback test and
reported, as the acoustic-regression hook does for bulletins).

Status codes are append-only, like phrase codes: `0 safe`, `1 water`, `2 food`, `3 medical`, `4 rescue`.
Values 5 to 7 are rejected today and may be used by a later version, which would bump the version nibble.

Location quantization (about 110 m):
- `latQ = round((lat + 90) × 1000)`, 0 to 180000, fits 18 bits.
- `lonQ = round((lon + 180) × 1000)`, 0 to 360000, fits 19 bits.
- Decoded `lat = latQ / 1000 − 90`, `lon = lonQ / 1000 − 180`. A decoded value above its range is a `DecodeError`.
- 0.001° of longitude is smaller than 110 m away from the equator. That is finer, not coarser, by less than a factor of about 2 up to 60° latitude. Accepted: the spec says "about 100 m".
- Packing uses plain arithmetic (multiply and add, `Math.floor` division), not 32-bit shifts, since 37 bits exceed a JS bitwise int.

The drill flag is new relative to the request: it lets collectors keep practice check-ins apart from real ones (product rule 6). It uses a flag bit and no extra byte.

### Why this layout

- Magic first, so a collector routes with one byte compare and never feeds Echo bytes to the bulletin parser. `parseFrame` already returns `null` for non-`0xDA`, so existing code needs no change.
- CRC-16/CCITT detects every error burst of 16 bits or less. A one-byte change is an 8-bit burst, so **every single-byte corruption is caught**. That is what the property test relies on, and it holds by construction, not by chance.
- Reserved bits must be zero. A future version can use them, and old phones reject cleanly.
- Fixed lengths (10 or 15). The decoder checks the length against the flag before anything else, so there is no length field to abuse.

## Modules

### `src/shared/echo.ts` (pure, no DOM)

```ts
export const ECHO_MAGIC = 0xec;
export const ECHO_VERSION = 1;
export const ECHO_STATUSES = ['safe', 'water', 'food', 'medical', 'rescue'] as const;
export type EchoStatus = (typeof ECHO_STATUSES)[number];
export const ECHO_MAX_HOUSEHOLD = 15;

export interface EchoPacket {
  status: EchoStatus;
  household: number;            // 1..15
  id: number;                   // u24
  minutesSinceBulletin: number; // 0..65535
  drill: boolean;
  location: { lat: number; lon: number } | null; // already quantized on decode
}

export function encodeEcho(p: EchoPacket): Uint8Array;        // throws RangeError
export function decodeEcho(raw: Uint8Array): EchoPacket;      // throws DecodeError only
export function quantizeLocation(lat: number, lon: number): { lat: number; lon: number };
export function newEchoId(random?: (n: number) => Uint8Array): number; // crypto.getRandomValues
export function minutesSince(issuedAtMs: number, nowMs: number): number; // clamp 0..65535
export type Payload = { kind: 'bulletin' } | { kind: 'echo'; packet: EchoPacket } | { kind: 'unknown' };
export function classifyPayload(raw: Uint8Array): Payload;    // never throws
```

`decodeEcho` wraps its work so that an unexpected exception cannot escape: it is built only from
bounds-checked reads (reusing `ByteReader` and `DecodeError` from `bytes.ts`) and the checks listed
in Requirement 2.5. `classifyPayload` looks at byte 0: `0xDA` is bulletin, `0xEC` tries
`decodeEcho` and returns `unknown` on `DecodeError`, anything else is `unknown`.

`echo.ts` reuses `crc.ts` and `bytes.ts` and does not change them. Because `security.md` and the
wire-format guard hook match `{seal,bulletin,frames,bytes,crc}.ts`, extend both to include `echo.ts`
(task 9).

### `src/shared/echo-log.ts` (pure, no DOM)

```ts
export interface CheckIn {
  id: number; status: EchoStatus; household: number; drill: boolean;
  location: { lat: number; lon: number } | null;
  minutesSinceBulletin: number;
  raw: string;            // hex of the accepted packet, used for equality
  firstHeardAt: number;   // ms
  lastHeardAt: number;    // ms
  heard: number;          // times heard, >= 1
}
export type AddResult = 'added' | 'updated' | 'duplicate' | 'stale' | 'full';

export class EchoLog {
  constructor(opts?: { max?: number });          // default 5000
  add(packet: EchoPacket, now: number): AddResult;
  list(): CheckIn[];                              // sorted by firstHeardAt, then id
  summary(): EchoSummary;
  clear(): void;
  toJSON(): CheckIn[]; static fromJSON(data: unknown): EchoLog; // validates, for reload
}
export interface EchoSummary { total: number; people: number; withoutLocation: number; byStatus: Record<EchoStatus, number>; }
export function summaryLine(s: EchoSummary, label: (st: EchoStatus, n: number) => string): string;
export function exportEcho(log: EchoLog, now: Date): EchoExport; // Requirement 7
```

Add rules (Requirement 4.4):
- No entry for `id`: insert → `added` (or `full` if at `max`).
- Entry exists and `raw` equal: `heard += 1`, `lastHeardAt = now` → `duplicate`.
- Entry exists, `raw` differs, new `minutesSinceBulletin` ≥ stored: replace content, keep `firstHeardAt`, `heard += 1` → `updated`.
- Entry exists, `raw` differs, new minutes < stored: `heard += 1` only → `stale`.

**Idempotence.** The *content* of the list (everything except `heard` and `lastHeardAt`) is
unchanged by re-adding a packet that was already added. The property test compares content only,
using a `content()` projection (`id, status, household, drill, location, minutes, raw, firstHeardAt`).
`heard` and `lastHeardAt` are bookkeeping and are intentionally excluded.

A tie in minutes with different content replaces. This makes the outcome independent of arrival
order only when minutes differ. Equal minutes with different content is the one ambiguous case
(a collision or a quick edit). It is rare, and the later packet wins. Documented, not hidden.

`summary()` counts every stored check-in once. `people` is the sum of `household`.

### Routing: `src/shared/echo-collector.ts`

A small function used by both apps, so Ghostlight and Station behave the same:

```ts
export function collectPayload(raw: Uint8Array, log: EchoLog, now: number): AddResult | 'ignored';
```
It calls `classifyPayload`; only `echo` reaches the log. Ghostlight's receive callback becomes:
`parseFrame` first (as now); if that returns `null`, call `collectPayload` when Collector mode is on.
Bulletin handling is untouched.

### Transmission: `src/shared/echo-tx.ts`

```ts
export const ECHO_FIRST_DELAY_MS = [500, 3500] as const;  // random before first send
export const ECHO_REPEAT_GAP_MS  = [2500, 6000] as const; // random between first and second
export function echoSchedule(random: () => number): { firstDelayMs: number; gapMs: number };
export function buildEchoClip(modem: Modem, packet: Uint8Array, speed?: Speed): Float32Array; // one packet
```
`echoSchedule` is pure so tests can check ranges. The clip is encoded once and played twice, so the
two transmissions are byte-identical (and sample-identical). The airtime of one packet is added
to the gap so the second send never starts before the first ends. Ghostlight plays with
`playSamples` (existing), after `await sleep(delay)` that can be cancelled.

Total worst-case time to finish: 3.5 s + packet + 6 s + packet, about 14 s. Shown to the person.

Speed: `fast`, the existing default. (`fastest` is less reliable in a crowd with echo; to be confirmed in the loopback test.)

### Ghostlight UI: `src/ghostlight/echo-panel.ts` and `ghostlight.css`

`main.ts` is already 828 lines, so the panel lives in its own file and `main.ts` only mounts it
inside `showBulletin` and passes a small context:

```ts
interface EchoPanelContext {
  lang: Lang; bulletin: { issuedAt: number; drill: boolean; tag: number };
  getPosition(): { lat: number; lon: number } | null;   // existing GPS state, if on
  play(samples: Float32Array, sampleRate: number): Playback; // existing audio context
  pauseListening(): void; resumeListening(): void;
}
```

Behaviour:
- Per-bulletin state `{ id, status?, household }` is kept in memory and `localStorage` keyed by the bulletin tag so that "Send again" and updates reuse the id. A new bulletin gets a new id.
- Status buttons: `role="radiogroup"` with `role="radio"` buttons and roving tabindex. Each has a Lucide icon (decorative) and the text. Proposed icons: `ShieldCheck`, `Droplets`, `Utensils`, `HeartPulse`, `LifeBuoy`. `hasIcon` must confirm they exist in `icons.ts`; add imports if not.
- Household: `−` button, number field (`inputmode="numeric"`, min 1, max 15), `+` button. Out-of-range text clamps.
- Location: a switch. When on, it uses the existing position if known, else asks once with `getCurrentPosition` (timeout 8 s). On failure, it sends without location and says so.
- States: `idle → waiting (countdown words) → sending 1 of 2 → sending 2 of 2 → sent`, plus `error`. An `aria-live="polite"` region announces each change. Cancel is always available while waiting or sending.
- Hearing: while in `waiting` or `sending`, call `pauseListening()`; resume after. This avoids self-decoding and feedback.

Collector UI (`src/ghostlight/collector.ts`): a switch "Collect check-ins" in the menu or footer, a
live count and status summary, "Export JSON", "Clear list". It holds an `EchoLog` persisted to
`localStorage` (`dead-air:echo-log`), writing at most once per second.

### Station UI: `src/station/echo.ts` and `station.css`

- A "Check-ins" panel with: listen switch, summary (`summaryLine`), a status filter, "Export JSON", "Clear list", live region.
- Mic capture reuses the same code path as Ghostlight (AudioContext + `ScriptProcessor`/worklet as used in `ghostlight/main.ts`) with a separate receive `Modem`. If there is no shared helper yet, extract a small `src/shared/ui/listen.ts` as part of task 6 without changing Ghostlight behaviour.
- Map layer: `L.layerGroup` of `L.marker` using `L.divIcon`. The icon is an inline SVG with the status shape, the status colour, and a letter or glyph. Marker `title` is the status in words (keyboard and screen reader).
- Marker palette (all ≥ 3:1 against the map, with a white outline; shapes differ so colour is never alone):

| Status | Colour | Shape |
|---|---|---|
| rescue | `#d32f2f` | octagon |
| medical | `#e65100` | cross |
| water | `#1565c0` | drop |
| food | `#6a1b9a` | square |
| safe | `#2e7d32` | circle |

- Markers cluster nothing in v1. At 5,000 points, Leaflet markers are slow, so the layer draws at most 1,000 markers (most urgent first) and the panel says "Showing 1000 of N" in words. Summary counts still include all.
- When the Station is "ON AIR", listening pauses (Requirement 5.3).
- Export: `Blob` + `URL.createObjectURL` + a temporary `<a download="dead-air-echo-YYYYMMDD-HHMM.json">`.

### Export format

```json
{
  "format": "dead-air-echo",
  "version": 1,
  "exportedAt": "2026-12-04T10:15:00.000Z",
  "summary": { "total": 16, "people": 41, "withoutLocation": 2,
               "byStatus": { "safe": 12, "water": 3, "food": 0, "medical": 0, "rescue": 1 } },
  "checkIns": [
    { "id": "a1f3", "status": "water", "household": 3, "lat": 35.595, "lon": -82.551,
      "drill": true, "minutesSinceBulletin": 22,
      "firstHeardAt": "2026-12-04T10:02:11.000Z", "lastHeardAt": "2026-12-04T10:02:19.000Z", "heard": 2 }
  ]
}
```

## UI strings (all 8 languages in `src/shared/i18n/ui.json`)

Ghostlight strings are in all 8 languages. Station-only panel text is English in `src/station/echo.ts` (the Station is English-only today). The status names, shared by both, come from `ui.json`.

Keys (English text in the table; placeholders must match in every language):

| Key | English |
|---|---|
| `echo_title` | Check in |
| `echo_intro` | Tell helpers how you are. This works with no signal. |
| `echo_status_label` | How are you? |
| `echo_safe` / `echo_water` / `echo_food` / `echo_medical` / `echo_rescue` | Safe / Need water / Need food / Need medical help / Need rescue |
| `echo_household` | People with you, including you |
| `echo_household_less` / `echo_household_more` | Fewer people / More people |
| `echo_location` | Share my approximate location (about 100 m) |
| `echo_location_none` | No location will be sent |
| `echo_will_send` | You will send: {status}, {n} people, {place} |
| `echo_privacy` | No name is sent. Anyone nearby can hear the sound. |
| `echo_send` / `echo_cancel` / `echo_again` | Send check-in / Cancel / Send again |
| `echo_waiting` | Waiting a few seconds so phones do not talk at once… |
| `echo_sending` | Sending {i} of 2… |
| `echo_sent` | Check-in sent |
| `echo_failed` | Could not play the sound. Turn up the volume and try again. |
| `echo_collect` | Collect check-ins |
| `echo_collect_hint` | Keep this phone near people. It listens for check-ins. |
| `echo_collected` | {n} check-ins, {people} people |
| `echo_list_full` | List is full |
| `echo_new` | New check-in: {status}, {n} people |
| `echo_export` / `echo_clear` | Export JSON / Clear list |
| `echo_clear_confirm` | Clear all check-ins from this device? |
| `echo_unverified` | Unverified. Heard by sound. |
| `echo_empty` | No check-ins yet. |
| `echo_no_location` | {n} without location |
| `echo_showing` | Showing {shown} of {total} |
| `echo_heard` | Heard {n} times, {ago} ago |
| `echo_listening_paused` | Not listening while on air |
| `echo_mic_denied` | Microphone is blocked. Allow it in the browser settings. |
| `echo_filter_all` | All |

Status counts in the summary are built from `echo_<status>` plus the number, so the summary
works in every language with no new plural logic (for example "Safe: 12"). The
`{status}` / `{place}` placeholders are filled with other translated strings. Existing key and
phrase codes are unchanged. Translations are drafts and need native review (README already says so).

## Error handling

| Case | Behaviour |
|---|---|
| Random bytes / truncated / extended packet | `DecodeError`; collector drops it silently, no UI change |
| Bulletin frame in Echo decoder | `DecodeError` (wrong magic) |
| Echo packet in `parseFrame` | `null` (existing behaviour, checked by test) |
| Geolocation denied or timeout | send without location, tell the person |
| Audio context blocked | the Send tap is a user gesture; resume the context there |
| `localStorage` full or blocked | keep the list in memory, show "Not saved on this device" |
| Corrupt stored log | `fromJSON` validates each entry; invalid ones are skipped, never crash |
| Log full (5000) | `full`, not added, banner says so |

## Threats and limits

- **Spoofing and flooding.** Anyone can emit Echo packets. Mitigations: unverified labelling, 5000 cap, no automatic action. Not solved: signed check-ins would need a key per phone, which conflicts with "anonymous". Documented in the README.
- **Eavesdropping.** The sound is audible to anyone nearby, and location is about 110 m. The panel says so before sending.
- **Id collisions.** 24-bit ids collide about 0.003% at 36 phones and 0.3% at 300. Same id with different content is treated as an update.
- **Channel.** ggwave packets that overlap in time are lost. The random delays and two sends lower the loss. They do not remove it. Collector counts are a lower bound. The UI says "at least".
- **Privacy of timing.** Minutes since the bulletin is coarse and not a clock time.

## Testing strategy

All in Vitest with `fast-check` (new devDependency, `npm i -D fast-check`).

`tests/echo.test.ts` (codec, properties):
1. Arbitrary `EchoPacket` (status from the enum, household 1 to 15, id u16, minutes 0 to 65535, drill bool, location null or lat in −90..90 and lon in −180..180). `decodeEcho(encodeEcho(p))` equals `p` with location replaced by `quantizeLocation(...)`. Also `encodeEcho` length is 15 or 10.
2. Arbitrary valid packet, arbitrary byte index, arbitrary replacement byte that differs: `decodeEcho` throws `DecodeError`.
3. `fc.uint8Array({ maxLength: 300 })`: result is a packet or the thrown error is a `DecodeError`. Also arbitrary bytes starting with `0xEC` (biased generator) to get past the magic check. `classifyPayload` never throws.
4. Quantization is idempotent and within 0.0005° of the input.

`tests/echo-log.test.ts` (log, properties):
1. Idempotent: for any array of packets and arrival times, `add` of the whole sequence twice has the same `content()` as once.
2. Byte-equal duplicates in any order give the same content.
3. `summary()` equals an independent count via a `Map` reference model; `people` equals the sum.
4. Different-content same-id rule: newer minutes wins, older is `stale`.
5. `fromJSON(toJSON())` round-trips. `exportEcho` is deterministic and sorted.
6. Log never exceeds `max`.

`tests/echo-routing.test.ts`: bulletin frame → ignored by the collector; Echo → ignored by `parseFrame` and `Reassembler`; garbage → `ignored`.

`tests/echo-loopback.test.ts` (acoustic, like `loopback.test.ts`): encode an Echo packet and a bulletin frame
into one noisy clip, decode through `Modem`, route both correctly. Report packet size and
seconds of audio.

`tests/phrasebook.test.ts` is unchanged and covers the new `ui.json` keys. Add one small test that every
`echo_*` key used in code exists (read from the key list in `echo-panel.ts`).

Existing tests are not edited.

## Alternatives considered

| Choice | Alternatives | Why this one |
|---|---|---|
| New magic `0xEC` and separate decoder | Reuse the frame format with a "kind" bit | Frame header is 4 bytes and would nearly double an Echo packet. A separate magic leaves the bulletin format untouched. |
| CRC-16 only | HMAC or signature | Anonymous phones have no key. CRC is enough to detect all single-byte errors. Authenticity is explicitly out of scope. |
| Variable length (10 or 15) | Fixed 15 with zero location | Saves 5 bytes (about 350 ms) when no GPS. Cost: one length check. |
| Two sends, random delay | Carrier sense (listen first) | Phones may be in noisy places. Carrier sense is a later improvement and keeps the same packet. |
| Same id for updates | New id per send | Stops double counting when someone changes their answer. Cost: a rare id collision hides a person (24-bit id). |
| Separate files `echo.ts`, `echo-log.ts`, ... | One big `echo.ts` | Matches "small files named after what they do" in `structure.md`. |
