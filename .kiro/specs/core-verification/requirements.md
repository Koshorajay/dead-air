# Core verification: requirements

## Introduction

This spec pins down the DEAD AIR core exactly as it is built, then hardens it with property-based
tests. The core is:

- the bulletin wire format v1: `src/shared/bulletin.ts`, `bytes.ts`, `crc.ts`
- framing and reassembly: `src/shared/frames.ts`
- the Ed25519 seal: `src/shared/seal.ts`
- the geo helpers used for guidance: `src/shared/geo.ts`

Part A describes the code as it was written before this spec (commit `4d878a3`). Part B lists
behaviour that the code did **not** have, found by reading it and by the property tests. Each
Part B item has a regression test. Part C lists what the property tests check. `design.md` has
the byte layout, limits, versioning rules and threat model.

### Glossary

- **Bulletin bytes**: the output of `encodeBulletin`, optionally with a 64-byte signature.
- **Signed part**: the bulletin body plus its CRC. The signature covers exactly this.
- **Frame**: one 4-byte header plus up to 48 data bytes, sent as one ggwave transmission.
- **Tag**: the 16-bit value in a frame header, equal to `crc16(bulletin bytes)`.
- **Quantization tolerance**: coordinates 5e-5° (plus 1e-6° for float rounding), times 30 s, integers exact.
- **Hostile bytes**: any input from the microphone, a file or a relay. No assumption about it holds.

### Out of scope

- The acoustic layer (`ggwave.ts`, `audio.ts`). `tests/loopback.test.ts` covers it.
- Echo packets (`echo*.ts`). `.kiro/specs/echo` covers them.
- Phrase text and translations.
- Any change to the byte layout. Part B does not change it, so `BULLETIN_VERSION` stays `1`.

## Part A. Behaviour as implemented

### A1. Encoding

1. THE encoder SHALL write, in order and big-endian: version `u8` (1), flags `u8`, issuerId `u16`, serial `u16`, issuedAt `u32`, validMinutes `u16`, hazard `u8`, origin latitude `i32` and longitude `i32` (degrees × 1e5), zone, places, messages, optional nextBroadcast `u16`, CRC `u16`, optional signature (64 bytes).
2. THE flags byte SHALL be: bit 0 drill, bit 1 signed, bit 2 has next-broadcast, bits 4 to 5 severity, bits 3, 6 and 7 zero.
3. THE issuedAt field SHALL hold whole minutes since 2020-01-01T00:00Z, rounded to the nearest minute.
4. THE origin SHALL be the centroid of the zone points, or of the places if the zone is empty, or `(0, 0)` if both are empty.
5. THE zone and place coordinates SHALL be written as `i16` offsets from the (rounded) origin in 1e-4° steps. A longitude offset SHALL be taken the short way round the antimeridian.
6. THE encoder SHALL write each place as `u8 type<<4 | flags` (open 1, pets 2, accessible 4, power 8), `i16` dLat, `i16` dLon, then a length-prefixed (`u8`) UTF-8 label.
7. THE encoder SHALL write each message as `u16 kind<<14 | code`, followed by a parameter whose kind comes from the phrasebook when the code is known, else from `message.kind`, else `none`. Kinds: `none` 0 bits and no parameter; `time` 1 and a `u16` of minutes after issuedAt; `number` 2 and a `u16`; `text` 3 and a length-prefixed UTF-8 string.
8. THE encoder SHALL append the CRC-16/CCITT-FALSE of the body, big-endian, and then the signature if one is given.
9. THE encoder SHALL throw `BulletinError` for more than 24 zone points, 12 places or 12 messages; an issue time before 2020; a coordinate outside ±90° latitude or ±180° longitude; a place type outside 0 to 15; a phrase code outside 0 to 0x3FFF; a signature that is not 64 bytes; and an offset beyond ±32767 steps (about 350 km in latitude).
10. THE encoder SHALL cut a place label to 20 bytes and a text parameter to 24 bytes of UTF-8, dropping whole code points from the end.
11. THE encoder SHALL be deterministic: the same bulletin always gives the same bytes.

### A2. Decoding

1. THE decoder SHALL accept only version 1 and throw `DecodeError` for any other version.
2. THE decoder SHALL throw `DecodeError` for truncated input, a CRC mismatch, and any bytes after the end of the bulletin (after the signature when signed, after the CRC otherwise).
3. THE decoder SHALL return `signed` from flags bit 1, and a 64-byte `signature` only when signed.
4. THE decoder SHALL return `signedBytes` as a copy of the bytes from offset 0 up to and including the CRC.
5. THE decoder SHALL keep a message with an unknown phrase code, with the kind taken from the wire.
6. THE decoder SHALL accept up to 255 zone points, places and messages, and labels up to 255 bytes. The limits in A1.9 apply to the encoder only.
7. THE decoder SHALL round decoded coordinates to 6 decimals and wrap longitudes into ±180°.

### A3. CRC

1. THE `crc16` function SHALL be CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF, no reflection, no final XOR. `crc16("123456789")` is `0x29B1`.

### A4. Framing and reassembly

1. THE `splitIntoFrames` function SHALL cut the bulletin bytes into chunks of `frameBytes − 4` bytes (default `frameBytes` 52) and prefix each with: magic `0xDA`, `u16` tag, `u8 index<<4 | (total−1)`.
2. THE tag SHALL be `crc16` of the whole bulletin bytes.
3. THE `splitIntoFrames` function SHALL throw `RangeError` for an empty bulletin, for `frameBytes` of 4 or less or above 140, and for more than 16 frames.
4. THE `parseFrame` function SHALL return `null` for input of 4 bytes or fewer, a first byte other than `0xDA`, or an index not below total. It SHALL never throw.
5. THE `Reassembler.push` function SHALL return `null` for anything `parseFrame` rejects.
6. THE `Reassembler.push` function SHALL report `received`, `count`, `total`, `tag` and `isNew` for the frame set, and `complete` only when all frames are present and `crc16(concatenated data) === tag`.
7. IF all frames are present and the CRC does not match the tag, THEN THE `Reassembler` SHALL discard that set and report a count of 0.
8. THE `Reassembler` SHALL drop sets not updated for 60 minutes.
9. WHEN a set is complete and a duplicate frame arrives, THE `Reassembler` SHALL report `complete` again with `isNew` false.

### A5. Seal

1. THE `checkSeal` function SHALL return `unsigned` when the bulletin is not signed.
2. THE `checkSeal` function SHALL return `broken` with reason `unknown-issuer` when `issuerId` is not in `TRUSTED_ISSUERS`, without verifying the signature.
3. THE `checkSeal` function SHALL return `sealed` only when the Ed25519 signature verifies over `signedBytes` with the public key of the issuer named by `issuerId`.
4. IF verification fails or throws, THEN THE `checkSeal` function SHALL return `broken` with reason `bad-signature`.
5. THE demo secret key SHALL stay public and labelled as demo.

### A6. Geo

1. THE `distance` function SHALL return the haversine distance in metres on a sphere of radius 6371008.8 m.
2. THE `bearing` function SHALL return the initial bearing in degrees clockwise from north, in `[0, 360)`.
3. THE `pointInPolygon` function SHALL use ray casting on raw latitude and longitude and return `false` for fewer than 3 points.
4. THE `distanceToPolygon` function SHALL return 0 when `pointInPolygon` is true, otherwise the distance in metres to the nearest edge on a local flat projection around the point, and `Infinity` for an empty polygon.
5. THE `centroid` function SHALL return the mean of the points, unwrapping longitudes around the first point so shapes that cross ±180° work, and `[0, 0]` for no points.

## Part B. Hardening requirements

Each item was violated by the code before this spec. The finding number (F1, F2, …) is the
same one used in `design.md` and the pull request. Items are written as they hold after the fixes.

### B1. Errors are typed and values are never silently changed (F1, F2, F3, F12)

1. THE encoder SHALL throw `BulletinError`, and no other error type, for any input outside the ranges in design.md: non-integer or out-of-range `issuerId`, `serial`, `hazard`, `severity`, place `type` and phrase `code`; non-finite or out-of-range times; `validMinutes` that rounds outside 1 to 65535; a `number` parameter that rounds outside 0 to 65535; a `time` parameter more than 65535 minutes after issuedAt; a `nextBroadcastAt` before issuedAt or more than 65535 minutes after it; `NaN` or `Infinity` anywhere; a label or text parameter with a lone surrogate.
2. THE encoder SHALL NOT silently change a value other than by the quantization in A1.3, A1.5, A1.10 and by two rounding rules: a `time` parameter earlier than issuedAt is sent as issuedAt, and a fractional `number` or `validMinutes` is rounded to the nearest integer.
3. THE encoder SHALL throw `BulletinError` when the encoded bulletin, including the 64-byte signature when `willSign`, is longer than `MAX_BULLETIN_BYTES` (768, which is 16 frames of 48 bytes). A bulletin that encodes SHALL always be accepted by `splitIntoFrames` at the default frame size.
4. THE `splitIntoFrames` function SHALL throw `RangeError` when `frameBytes` is not an integer.

### B2. Text is exact (F4, F11)

1. THE codec SHALL round-trip any label or text parameter made of valid Unicode, including U+FEFF, U+0000 and characters outside the BMP, unchanged when it fits the byte limit, and as a code-point prefix when it does not.
2. THE decoder SHALL throw `DecodeError` for a label or text parameter that is not valid UTF-8.
3. THE encoder SHALL cut text in time proportional to its length.

### B3. Decoded coordinates are valid (F5, F6)

1. THE decoder SHALL return latitudes in `[−90, 90]` and longitudes in `[−180, 180]` for any bytes it accepts.
2. THE decoder SHALL throw `DecodeError` for an origin outside ±90° latitude or ±180° longitude.

### B4. Frame sets are bounded and tolerate tag collisions (F7)

1. THE `Reassembler` SHALL hold at most 32 partial sets (one per tag and frame count), dropping the least recently updated first, and at most 3 distinct payloads per index.
2. WHEN a frame has the same tag and total as a partial set but different data at an index the set already holds, THE `Reassembler` SHALL keep both payloads and SHALL NOT overwrite.
3. WHEN every index is covered, THE `Reassembler` SHALL search at most 512 combinations of one payload per index, with the newest frame fixed, and report `complete` for the first whose `crc16` equals the tag. It SHALL search once per new payload, not once per repeated frame.
4. IF every index is covered and no combination matches, THEN THE `Reassembler` SHALL keep the payloads and report no `complete`.
5. THE `Reassembler` SHALL never report `complete` bytes whose `crc16` differs from the tag.
6. WHEN two different bulletins have different tags, THE `Reassembler` SHALL reassemble both exactly, whatever the interleaving.
7. WHEN two different bulletins have the same tag (every unsigned bulletin has tag `0x0000`), THE `Reassembler` SHALL reassemble both exactly when their frames arrive in index order, one after the other or interleaved. For any other order it SHALL report only bytes that pass B4.5.
8. THE Ghostlight SHALL identify a received bulletin by its bytes, not by its tag: `bytesEqual` to decide whether it is new, `bulletinKey` (32-bit FNV-1a) as the key for Echo state, and `splitIntoFrames(bytes)` for the frames it relays.

### B5. Geo works across ±180° and at the boundary (F9, F10)

1. THE `pointInPolygon` function SHALL give the same answer for a polygon and point after any shift of all longitudes, wrapped into ±180°.
2. THE `pointInPolygon` function SHALL be true exactly when `distanceToPolygon` is 0, for any polygon of one or more points. A point on an edge or vertex is inside.
3. THE `distanceToPolygon` function SHALL be unchanged by the same longitude shift, within 1 m.

## Part C. Properties and checks

Each is implemented in `tests/core.pbt.test.ts` (and `tests/core.regressions.test.ts` for named
counterexamples). Generators are in `tests/core-arb.ts`.

1. WHEN a bulletin is valid (zones up to 24 points anywhere on Earth, including across ±180° and near the poles, up to 12 places, up to 12 messages of every parameter kind, Unicode labels), THE codec SHALL either throw `BulletinError` or round-trip within the quantization tolerance, with every other field equal after the rounding rules in B1.2.
2. THE encoded size SHALL be a function of the bulletin's structure only: the same bulletin gives the same bytes, and a bulletin that is rejected for size is rejected whatever its coordinates.
3. FOR ANY bulletin that encodes, THE frames SHALL reassemble to the exact bytes in any order with any duplicates, and SHALL stay incomplete while any frame is missing.
4. FOR ANY two bulletins with different tags, interleaved frames SHALL never mix.
5. FOR ANY bytes, `decodeBulletin` SHALL return a value or throw `DecodeError`; `parseFrame` and `Reassembler.push` SHALL return a value and never throw. None SHALL take more than a small fixed time.
6. FOR ANY sealed bulletin, flipping any single bit SHALL never give state `sealed`.
7. FOR ANY secret key other than the issuer's, a bulletin signed with it SHALL be `broken`.
8. FOR ANY point and polygon, `pointInPolygon` SHALL agree with `distanceToPolygon === 0`; `centroid` SHALL handle the antimeridian; `bearing` SHALL be in `[0, 360)`.
9. FOR ANY bytes, CRC-16 of a message followed by its CRC SHALL be 0, and any single bit flip SHALL change the CRC.
