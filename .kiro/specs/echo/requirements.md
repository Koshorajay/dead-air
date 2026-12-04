# Echo: two-way check-ins. Requirements

## Introduction

Today the DEAD AIR link is one-way: Station broadcasts, Ghostlight receives. Echo lets a person
answer back with no internet. After a bulletin is shown, Ghostlight offers a **Check in** panel.
The person picks one status and a household size. Ghostlight plays a tiny sound packet (an
**Echo packet**) through the speaker. A **collector** (a volunteer phone running Ghostlight, or
the Station laptop) hears it, de-duplicates it, and keeps a list. The Station shows the list on
its map and in a summary, and exports it as JSON.

### Glossary

- **Echo packet**: the 10 to 15 byte message a phone sends back. Defined in design.md.
- **Collector**: a device with Collector mode on. It listens for Echo packets.
- **Check-in**: one decoded, accepted Echo packet, stored in the collector's list.
- **Status**: one of `safe`, `water`, `food`, `medical`, `rescue`.
- **Bulletin frame**: an existing frame starting with `0xDA`.

### Out of scope

- Names, phone numbers, free text, photos, or any personal data.
- Authenticating the sender. Echo packets are not signed (see Requirement 9).
- Relaying Echo packets between collectors. Collectors can only export JSON.
- Internet upload of check-ins.
- Replying to a person (no Station-to-phone acknowledgement in v1).

## Requirements

### 1. Check in panel (Ghostlight)

**User story:** As a person who received a bulletin, I want to say how I am in two taps, so that
rescuers know without my needing signal.

1. WHEN a bulletin is shown, THE Ghostlight SHALL show a Check in panel below the bulletin guidance.
2. THE panel SHALL offer exactly five statuses, as single-choice buttons: Safe, Need water, Need food, Need medical help, Need rescue.
3. THE panel SHALL offer a household size from 1 to 15, defaulting to 1, with minus and plus buttons and a typed field.
4. THE Send button SHALL stay disabled until a status is chosen.
5. THE panel SHALL show a "Share my approximate location" switch. It is on only if the person turns it on, and it is only offered when the browser has geolocation.
6. WHEN the person sends, THE panel SHALL show what will be sent in words (status, household size, "location within about 100 m" or "no location") before and after sending.
7. IF the bulletin is a drill, THEN THE panel SHALL show the drill banner and THE Echo packet SHALL carry the drill flag (see design.md), so collectors can label it.
8. IF the bulletin has expired, THEN THE panel SHALL still be available.
9. THE panel SHALL work with no network. Ghostlight SHALL make no network request for Echo.

### 2. Echo packet (codec)

**User story:** As a developer, I want a tiny, strict packet format, so that every byte of airtime counts and bad input is harmless.

1. THE packet SHALL start with its own magic byte `0xEC`, different from the bulletin frame magic `0xDA`.
2. THE packet SHALL carry: version, status, household size (1 to 15), an anonymous random 24-bit id, minutes since the bulletin was issued (0 to 65535, saturating), an optional location, and a CRC-16/CCITT-FALSE over every earlier byte.
3. THE packet SHALL be 15 bytes with a location and 10 bytes without. It SHALL fit in one ggwave transmission.
4. THE location SHALL be quantized to 0.001° (about 110 m of latitude). THE packet SHALL never carry finer location than that.
5. THE decoder SHALL throw `DecodeError`, and nothing else, for any input that is not a valid packet: wrong magic, unknown version, wrong length, nonzero reserved bits, status above 4, household 0 or above 15, out-of-range location, bad CRC.
6. THE decoder SHALL treat all bytes as hostile: no hang, no unbounded allocation.
7. THE encoder SHALL throw `RangeError` for status or household outside range, or location outside valid latitude and longitude.
8. THE packet SHALL carry no name, device id, or other identifier than the random id.
9. THE id SHALL be generated from `crypto.getRandomValues` and SHALL NOT be derived from the device, stored across bulletins, or reused for a different bulletin.

### 3. Transmission (Ghostlight)

1. WHEN the person sends, THE Ghostlight SHALL encode the packet with the existing `Modem` and play it through the speaker.
2. THE Ghostlight SHALL play the packet twice, with a random delay before the first and a random gap before the second, so that phones in a crowd collide less. Delays are defined in design.md.
3. THE two transmissions SHALL be byte-identical.
4. WHILE transmitting, THE Ghostlight SHALL not decode its own microphone input as a collector.
5. WHILE waiting and transmitting, THE panel SHALL show progress in words and in an `aria-live` region, and SHALL offer Cancel.
6. WHEN both transmissions finish, THE panel SHALL say "Check-in sent" and offer "Send again". "Send again" SHALL reuse the same id, so collectors replace instead of double-count.
7. IF the person picks a different status or household size and sends again for the same bulletin, THEN THE new packet SHALL use the same id (an update).
8. IF audio playback fails, THEN THE panel SHALL say so in plain words and keep the choices.

### 4. Collector mode

**User story:** As a volunteer, I want my phone to listen for check-ins, so that I can pass the count to the shelter or rescue team.

1. THE Ghostlight SHALL offer a "Collect check-ins" switch. It is off by default.
2. WHILE Collector mode is on, THE Ghostlight SHALL listen and route each decoded payload: Echo packets to the check-in list, bulletin frames to the existing reassembler.
3. THE collector SHALL ignore bulletin frames for the check-in list, and Echo packets for the bulletin reassembler. A payload that is neither SHALL be dropped silently.
4. THE collector SHALL de-duplicate by id: a packet whose bytes equal the stored packet for that id is ignored. A packet with the same id and different content replaces the stored one only if its minutes-since-bulletin is greater than or equal to the stored value (it is newer or equal). Older ones are ignored.
5. De-duplication SHALL be idempotent: adding the same packet any number of times gives the same list as adding it once.
6. THE collector SHALL keep, per check-in: id, status, household size, location (if any), drill flag, minutes since bulletin, first-heard time, last-heard time, and how many times it was heard.
7. THE collector SHALL show counts per status, the number of check-ins, and the total people (sum of household sizes). All of them in an `aria-live` region.
8. THE collector SHALL keep the list across page reloads on the device (local storage) and SHALL offer "Clear list" with a confirmation.
9. THE collector SHALL offer "Export JSON" (see Requirement 7).
10. THE list SHALL hold at most 5,000 check-ins. Beyond that, THE collector SHALL stop adding and say "List is full" (it SHALL NOT drop old entries silently).

### 5. Collector mode on the Station

1. THE Station SHALL offer a Check-ins panel with a "Listen for check-ins" switch, off by default, using the laptop microphone.
2. THE Station SHALL reuse the same shared collector code as Ghostlight (one implementation, one test suite).
3. THE Station SHALL not listen while it is playing a broadcast ("ON AIR"), and SHALL say so.
4. IF microphone permission is denied, THEN THE panel SHALL say so and how to fix it.

### 6. Station map and summary

1. THE Station map SHALL draw one marker per check-in that has a location. Markers are coloured by status.
2. Colour SHALL NOT be the only signal: each marker also has a distinct shape or glyph for its status, and a text label (title and popup) in words.
3. THE marker popup SHALL show status, household size, how long ago it was heard, and times heard. It SHALL show nothing else.
4. THE summary panel SHALL list counts by status, for example "12 Safe, 3 Need water, 1 Needs rescue", ordered with most urgent first (rescue, medical, water, food, safe). It SHALL also show total check-ins and total people.
5. Check-ins without a location SHALL count in the summary and SHALL be listed as "N without location".
6. THE panel SHALL have a filter by status that also filters the map.
7. IF there are no check-ins, THEN THE panel SHALL show an empty-state sentence.
8. WHEN a new check-in arrives, THE summary SHALL update and THE live region SHALL announce it ("New check-in: Need water, 3 people").
9. Station map SHALL still use Leaflet and its existing tiles. Without tiles (offline), markers SHALL still draw.

### 7. Export

1. THE Station SHALL export check-ins as a `.json` file download. Ghostlight Collector mode SHALL export the same format.
2. THE file SHALL contain: `format: "dead-air-echo"`, `version: 1`, `exportedAt` (ISO 8601), `summary` (counts by status, total check-ins, total people), and `checkIns` (array).
3. EACH check-in SHALL contain: `id` (6-digit hex), `status` (string key), `household`, `lat` and `lon` (or `null`), `drill`, `minutesSinceBulletin`, `firstHeardAt`, `lastHeardAt` (ISO 8601), `heard`.
4. THE export SHALL contain no other data, and SHALL be deterministic: check-ins sorted by `firstHeardAt`, then `id`.
5. THE export function SHALL be pure and unit-testable in Node.

### 8. Language, accessibility and phrasebook

1. EVERY new UI string SHALL be added to `src/shared/i18n/ui.json` in all 8 languages (en, es, fr, hi, ta, ar, zh, vi), with identical placeholders. `tests/phrasebook.test.ts` SHALL pass.
2. Status names SHALL be UI strings, never sent on the wire. Only the status number travels.
3. Each status button SHALL show an icon (`aria-hidden`) and words. Touch targets SHALL be at least 44 px. The panel SHALL be reachable with one thumb.
4. THE status choice SHALL be a `radiogroup` with arrow-key support and visible focus.
5. THE panel and its containers SHALL set `dir` from `langInfo(lang).dir`.
6. Animations SHALL respect `prefers-reduced-motion`.
7. Text contrast SHALL meet WCAG AA at least. The Check in panel is calm UI: no static, no candles.
8. THE "Read aloud" feature SHALL read the same facts the Check in panel shows, in the selected language.
9. THE Station UI is English-only today, so Station-only strings (its Check-ins panel) MAY stay English in code. Every string shown in Ghostlight SHALL be in `ui.json` in all 8 languages.

### 9. Safety, privacy and trust

1. Echo packets are not authenticated. Anyone can make one. Counts are a lower bound, because overlapping sounds are lost, and THE UI SAYS "at least" next to totals. THE UI SHALL show collected check-ins as "unverified, heard by sound" and SHALL NOT use seal visuals for them.
2. THE collector SHALL NOT merge, hide or reorder check-ins to look more certain than they are.
3. THE Check in panel SHALL say, in plain words, that the sound can be heard by anyone nearby.
4. Location SHALL be off unless the person turns it on. Declined or failed geolocation SHALL send a packet without location.
5. No check-in data SHALL leave the device except by the volunteer's own "Export JSON".
6. THE Station SHALL NOT use Echo data to change a bulletin automatically.

### 10. Non-regression

1. Bulletin wire format, frames, seal, and phrase codes SHALL NOT change. `BULLETIN_VERSION` stays as is.
2. All existing tests SHALL keep passing: `npm test`, `npm run typecheck`, `npm run build`.
3. Ghostlight SHALL keep working offline (PWA precache includes the new code).
4. The existing bulletin listening, Practice broadcast and Pass it on SHALL behave as before.

### 11. Tests

1. THE Echo codec SHALL have property-based tests with `fast-check` that check:
   1. round trip: `decode(encode(p))` equals `p` (location equal to its quantized value);
   2. any single-byte corruption of a valid packet is rejected with `DecodeError`;
   3. any random byte array (including empty and very long) either decodes to a valid packet or throws `DecodeError`, and never any other error;
   4. de-duplication is idempotent: adding a packet (or a whole list) twice gives the same log as adding it once;
   5. the log is independent of the order of identical-id packets that are byte-equal, and the summary equals counts computed independently.
2. THE Echo codec SHALL also have example tests: exact bytes of a known packet, lengths 10 and 15, the bulletin frame magic being rejected, `parseFrame` returning `null` for an Echo packet.
3. THE suite SHALL include one acoustic loopback test: encode an Echo packet to audio, add noise, decode with the `Modem`, and collect it. It SHALL also check that a bulletin frame and an Echo packet in the same audio are routed correctly.
4. NO test SHALL need the network or a browser.

## Decisions

1. **Id is 24 bits** (decided by the owner). Collisions: about 0.003% at 36 phones, about 0.3% at 300. Same id with different content is an update.
2. Minutes since bulletin saturates at 65535 (about 45 days). Accepted.
