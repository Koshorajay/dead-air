# Core verification: design

## Byte layout, bulletin v1 (big-endian)

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | u8 | version | `BULLETIN_VERSION` = 1 |
| 1 | u8 | flags | bit 0 drill · bit 1 signed · bit 2 has next-broadcast · bit 3 reserved · bits 4 to 5 severity · bits 6 to 7 reserved |
| 2 | u16 | issuerId | selects the public key in `TRUSTED_ISSUERS` |
| 4 | u16 | serial | |
| 6 | u32 | issuedAt | minutes since 2020-01-01T00:00Z |
| 10 | u16 | validMinutes | encoder writes 1 to 65535 |
| 12 | u8 | hazard | catalog code |
| 13 | i32, i32 | origin lat, lon | degrees × 1e5. Centroid of the zone (or places) |
| 21 | u8 | nZone | encoder: 0 to 24. Decoder: 0 to 255 |
| | nZone × (i16, i16) | zone points | offsets from origin, degrees × 1e4, ±32767 |
| | u8 | nPlaces | encoder: 0 to 12 |
| | nPlaces × place | | `u8 type<<4 \| flags` · `i16 dLat` · `i16 dLon` · `u8 len` · label (≤ 20 bytes) |
| | u8 | nMessages | encoder: 0 to 12 |
| | nMessages × message | | `u16 kind<<14 \| code` · parameter by kind |
| | u16 | nextBroadcast | only when flag bit 2. Minutes after issuedAt |
| | u16 | crc16 | CRC-16/CCITT-FALSE over every earlier byte |
| | 64 bytes | signature | only when flag bit 1. Ed25519 over every earlier byte (body and CRC) |

Parameter by kind: `none` (0): nothing. `time` (1): `u16` minutes after issuedAt. `number` (2): `u16`.
`text` (3): `u8 len` and up to 24 bytes of UTF-8.

Reserved flag bits are written as 0. The v1 decoder does not check them (see "Versioning").

### Size

```
fixed       21   version, flags, issuer, serial, issuedAt, valid, hazard, origin
zone        1 + 4·z                      z ≤ 24     →  97 max
places      1 + Σ (6 + labelBytes)       p ≤ 12     → 313 max   (label ≤ 20)
messages    1 + Σ (2 + param)            m ≤ 12     → 325 max   (none 0, time 2, number 2, text 1 + ≤ 24)
nextBcast   0 or 2
crc         2
signature   0 or 64
```

The size depends only on counts and string byte lengths, never on coordinate values. The
largest bulletin v1 can describe is 21 + 97 + 313 + 325 + 2 + 2 + 64 = **824 bytes**.
Frames carry 48 data bytes and a bulletin has at most 16 frames, so the largest bulletin that
can be broadcast at the default frame size is **768 bytes** (`MAX_BULLETIN_BYTES`). The demo
bulletin is 229 bytes in 5 frames, about 21.7 s of audio.

## Limits

| Limit | Value | Enforced by |
|---|---|---|
| Zone points | 24 | encoder (`BulletinError`) |
| Places, messages | 12 each | encoder |
| Label, text parameter | 20, 24 bytes UTF-8 | encoder cuts on a code-point boundary |
| Offset from origin | ±32767 × 1e-4° (≈ 3.27° lat, ≈ 350 km at the equator; fewer km of longitude away from the equator) | encoder (`BulletinError`) |
| Phrase code | 0 to 0x3FFF | encoder |
| Place type | 0 to 15 | encoder |
| validMinutes | 1 to 65535 (about 45 days) | encoder |
| Time and next-broadcast offset | 0 to 65535 min after issuedAt | encoder |
| Bulletin size | 768 bytes | encoder (B1.3), `splitIntoFrames` |
| Frames | 16 per bulletin, 5 to 140 bytes each, default 52 | `splitIntoFrames` |
| `Reassembler` | 32 sets (tag and frame count), 3 payloads per index, 512 combinations per search, 60 min | `Reassembler` |

## Quantization

| Value | Stored as | Error after a round trip |
|---|---|---|
| Latitude, longitude of zone and places | 1e-4° offsets from a 1e-5° origin | ≤ 5e-5° (about 5.6 m), plus ≤ 5e-7° from decoding to 6 decimals |
| issuedAt, time parameters, nextBroadcast | whole minutes | ≤ 30 s |
| validMinutes, number parameter | rounded integer | ≤ 0.5 |
| Longitude at ±180° | wrapped | `+180` and `−180` are the same place |
| Latitude at ±90° | clamped by the decoder | decoded latitude never leaves ±90° |

## Versioning rules

1. The first byte is the version. A decoder accepts only the versions it knows and throws `DecodeError` for the rest. It never guesses.
2. Any change to the layout, to a field's meaning, or to a quantization step bumps `BULLETIN_VERSION`. A change that only rejects more inputs (tighter validation) does not.
3. Phrase, hazard and place codes are append-only. A decoder keeps unknown phrase codes and shows them as unknown.
4. Reserved flag bits (3, 6, 7) are written as 0. v1 decoders ignore them today. A future version that gives them meaning must bump the version, because a v1 phone would misread them.
5. The frame header has no version. Its magic `0xDA` is the only marker. A change to the frame layout or to how the tag is computed needs a new magic byte.
6. The signature always covers the whole body and CRC. Adding a field to a future version must keep that.

## Frames and reassembly

```
frame = 0xDA · tag(2) · (index<<4 | total−1) · data(1..136)
tag   = crc16(bulletin bytes)
```

A set is complete when every index in `0..total−1` is present and `crc16(data in order) = tag`.

**The tag is weak.** It is 16 bits, so two bulletins collide with probability 2⁻¹⁶. Worse, for an
**unsigned** bulletin the tag is always `0x0000`: the bulletin ends with `crc16(body)`, and the CRC of a
message followed by its own CRC is 0 for this CRC (property C9). Every unsigned bulletin therefore collides with every
other one. A signed bulletin ends with 64 signature bytes, so its tag behaves like a random 16-bit value.

Because the tag is part of the wire frame and old phones check `crc16(bytes) === tag`, the
fix does not change it. The `Reassembler` instead:

1. groups frames by tag and frame count (at most 32 groups, least recently updated dropped first);
2. keeps every distinct payload seen at an index (at most 3), instead of letting the last one win;
3. when every index is covered, tries up to 512 combinations of one payload per index, newest frame fixed, and accepts the first whose `crc16` equals the tag. The result is cached per payload, and a failed search is not repeated until a new payload arrives, so repeats of one frame cost nothing;
4. keeps the payloads when no combination matches, because the missing frame of a new bulletin may still be on the air. Nothing is shown until a combination matches.

Two bulletins that share a tag therefore both reassemble, in sequence or interleaved, as long as
the right frames eventually arrive: a frame that is the same in both bulletins is kept once and
serves both. What remains: a combination that is wrong but has the right CRC-16 is accepted with
probability 2⁻¹⁶ per combination tried. For an unsigned bulletin the body CRC is the same
check, so no second check stops it. It is shown as "not sealed", like every unsigned bulletin. A
bulletin that claims a seal still needs a valid signature. Jamming is also possible: a hostile
frame adds a payload, and with 3 payloads at every index of a 16-frame set the search budget runs out
before it finds the real bulletin. A later frame version needs a 32-bit or longer tag (see "Future work").

Ghostlight must not use the tag as the identity of a bulletin. Before this work it did, so a second,
different unsigned bulletin was ignored as "same bulletin" and shared Echo state with the first, and the
frames it relayed could mix two bulletins. It now uses `bulletinKey(bytes)` (a 32-bit FNV-1a) as the
storage key for Echo state, `bytesEqual` to decide "same bulletin", and `splitIntoFrames(bytes)` to
prepare frames to relay, so a relayed copy is always one bulletin.

## Threat model

Assets: a person must not believe a forged or altered order is official, must not be fooled into
a wrong action by a mangled decode, and the phone must not crash or stall.

| Threat | Attacker can | Defence | Residual risk |
|---|---|---|---|
| **Hostile bytes** to `decodeBulletin`, `parseFrame`, `Reassembler.push` | send any bytes with a speaker, a file or a relay | Every read is bounds-checked and throws `DecodeError`; counts are `u8`, so work is linear in the input; strings are decoded as strict UTF-8; origin range is checked and latitude is clamped; the `Reassembler` is bounded (below) | Decoded unsigned content is still attacker-chosen. It is shown as "not sealed" and is never upgraded |
| **Forged seal** (unsigned, wrong key, unknown issuer, edited bytes) | craft any bytes, recompute the CRC (it has no secret) | `sealed` needs a trusted issuerId and a valid Ed25519 signature over body and CRC. Unknown issuer is `broken` without verifying. Any one-bit change gives `broken` or a `DecodeError` | Needs the issuer's secret key. The demo key is public by design. Key rotation and revocation are not implemented |
| **Strip the seal** | clear flag bit 1, drop 64 bytes, fix the CRC | The result is `unsigned`, which Ghostlight shows as "not sealed". Never shown as sealed | A user who ignores the label can be fooled by an unsigned bulletin |
| **Replay** | record a real sealed bulletin and play it later | `issuedAt` and `validMinutes` are inside the signature, so `isExpired` can warn | Within its validity time a replay is indistinguishable from the real one. Serial numbers are not tracked |
| **Colliding frame tags** | send frames with a known tag (unsigned bulletins all use `0x0000`), or with a chosen tag and total | Sets are grouped by tag and total, hold at most 3 payloads per index, and a result is only reported if its CRC-16 equals the tag. Frames of two bulletins never merge into one result unless the CRC-16 also matches (2⁻¹⁶ per try) and then the bulletin still needs a valid body CRC, and a valid signature if it claims a seal | Jamming: hostile frames can exhaust the search budget (512), and 33 distinct tags can evict a real set. A sealed bulletin cannot be forged this way |
| **Resource exhaustion** | send many frames, huge labels, many tags | Fixed caps on sets (32), payloads per index (3) and combinations tried (512), so about 200 KB at most. Truncation is linear in the string length. No decode loop is longer than the input | The audio decoder (outside this spec) |
| **Wrong coordinates** | send coordinates outside the Earth or beyond ±90° | The decoder rejects an origin outside range and clamps latitude | A signed bulletin can still say anything the issuer signs |
| **Relay tampering** ("Pass it on") | change bytes in a copy | Copies carry the same bytes, so the seal still covers them. Ghostlight rebuilds frames from the verified bytes | |

Not covered: side channels, key storage on the Station, a compromised issuer, the acoustic layer.

## Geo

All geo helpers work offline on a sphere or a local flat plane. They are meant for areas up to a few
hundred kilometres across and not containing a pole.

- `distance`: haversine. Handles ±180° naturally.
- `bearing`: `atan2` result shifted to `[0, 360)`.
- `pointInPolygon`: longitudes are unwrapped around the polygon's first vertex, and the point is placed in the
  same frame, before the ray cast. A zone across ±180° works wherever the point is. A point on an edge or a
  vertex is inside, so the function is true exactly when `distanceToPolygon` is 0. This holds for polygons of one or two points as well.
- `distanceToPolygon`: 0 if inside, else the distance to the nearest edge on a local flat plane around the
  point, using the same unwrapped longitudes.
- `centroid`: unwraps longitudes around the first point. Valid for points spread less than 180° of longitude.

## Test design

| File | Contents |
|---|---|
| `tests/core-arb.ts` | fast-check generators: valid bulletins (Earth-wide origins, antimeridian, poles, Unicode), raw bytes, byte flips, polygons |
| `tests/core.pbt.test.ts` | the properties of requirements Part C (C1 to C9) plus the B-items |
| `tests/core.regressions.test.ts` | one named test per counterexample a property found, with the exact shrunk input |

Property tests run 200 to 500 cases each, so `npm test` stays under a few seconds. Seal properties
sign real Ed25519 bulletins, so they use fewer runs and a fixed list of bit positions per case.
fast-check prints the seed of a failing run. Set `FC_SEED` and `FC_RUNS` to reproduce or to run longer.

## Findings

Every row has a named test in `tests/core.regressions.test.ts` (same F-number) and was fixed in this change.
**How found**: *property* means a property in `core.pbt.test.ts` produced the shrunk counterexample on the code
as it was; *probe* means I saw it first by reading and running a script, and the property then confirmed it
(or, for F11 and F12, only passed after I fixed the generator that had been unable to produce the input).

| # | Where | What was wrong | Effect | How found |
|---|---|---|---|---|
| F1 | `bulletin.ts` | `hazard` 256, issue time beyond the 32-bit counter: plain `RangeError`. `severity` 4 was masked to 1 | Station showed a generic error; a wrong severity was broadcast | property |
| F2 | `bulletin.ts` | `validMinutes` 0, a `number` of -1, a `time` or next broadcast beyond 65535 minutes were clamped | A bulletin said something different from what the Station composed | property |
| F3 | `bulletin.ts`, `frames.ts` | A bulletin with every list full is 824 bytes, but 16 frames carry 768. It encoded and then failed at `splitIntoFrames` | Error after signing, with a different message | probe, then property |
| F4 | `bytes.ts` | `TextDecoder` dropped a leading U+FEFF; invalid UTF-8 became U+FFFD without error | Altered text under a valid seal check; two byte strings with the same meaning | property (a, b), probe (c) |
| F5 | `bulletin.ts` | Decoded latitudes could be 257.77° (offset added to a hostile origin) or 90.00005° at the pole | Distances and bearings from invalid points | property |
| F6 | `bulletin.ts` | An origin outside ±180° longitude with a valid CRC decoded | As F5 | property |
| F7 | `frames.ts`, Ghostlight | The tag of every unsigned bulletin is 0 (`crc16(body + its CRC) = 0`). Frames of two unsigned bulletins overwrote each other, so neither completed. Ghostlight used the tag as identity: a new unsigned bulletin was dropped as "same bulletin", shared Echo state, and relayed mixed frames. The set map was unbounded | Lost bulletins, wrong Echo id reuse, memory growth under a flood | property (interleaving); probe (tag 0, Ghostlight) |
| F8 | `frames.ts` | `splitIntoFrames(…, NaN)` returned `[]`; `4.0625` was accepted | Nothing broadcast, no error | property |
| F9 | `geo.ts` | `pointInPolygon` and `distanceToPolygon` ignored the antimeridian | "Outside the zone, 40,075 km" inside a zone across ±180° (Fiji, Chukotka, NZ Chatham) | property (distance), probe (inside) |
| F10 | `geo.ts` | A point on an edge or vertex had distance 0 but was not "inside"; one- and two-point polygons likewise | Guidance text said "outside, 0 m away" | property |
| F11 | `bytes.ts` | `utf8Truncate` was quadratic: 20,000 characters took 1.3 s | Stalled Station on a pasted long text | probe, then property |
| F12 | `bytes.ts` | A lone surrogate in a label or text became U+FFFD without error | Altered text | property (after the generator was fixed) |

Checked and found correct: every single-bit flip of a sealed bulletin (all 1,832 for the demo bulletin, and
random bulletins) is a `DecodeError` or not `sealed`; flips in the body or CRC are always caught by the
CRC (never reach the signature); other keys, unknown issuers, random signatures and a signature over
another bulletin are `broken`; stripping the seal gives `unsigned`; the CRC detects every single-bit flip;
`bearing` is in `[0, 360)` everywhere including the poles; `centroid` is correct across ±180°; the
decoders never threw anything but `DecodeError` and never took more than a few milliseconds.

## Future work (not done)

- Frame version 2 with a 32-bit tag over a hash of the bulletin, so unsigned bulletins and signed ones all have distinct tags.
- Check reserved flag bits (3, 6, 7) in the next version.
- A trust list with expiry and revocation for issuer keys.
- Reject, in the decoder, counts above the encoder limits (24, 12, 12). That is safe only if no issuer ever signs a larger bulletin.
