---
inclusion: fileMatch
fileMatchPattern: "src/shared/{seal,bulletin,frames,bytes,crc,geo,echo,echo-log,echo-collector,echo-tx}.ts"
---

# Security rules for the seal and the wire format

- Treat every received byte as hostile. Decoders must throw `DecodeError` on anything malformed;
  they must never crash, hang or allocate unbounded memory on random input.
- The signature covers the whole body **and** its CRC. Never verify a subset.
- A seal is `sealed` only if the issuer is in `TRUSTED_ISSUERS` **and** the signature verifies.
  Unknown issuer → `broken`. No signature → `unsigned`. Never upgrade these states in the UI.
- Relayed copies ("Pass it on") must be byte-identical to what was received, so seals survive.
- The demo secret key is public by design. Never present it as production key material.
- Echo packets (`echo.ts`) are **unauthenticated** (CRC only, no seal). Show collected check-ins as "unverified, heard by sound" and never with seal visuals. Collector counts are a lower bound.
- Echo carries no names or device ids. The id is random per bulletin; location is rounded to 0.001° and only sent if the person turns it on.
- Decoders are strict: strict UTF-8 (no replacement characters, a leading U+FEFF is kept), coordinates inside ±90° and ±180°, nothing after the end of the bulletin. A change that rejects more is fine. A change that accepts more needs a property and a design.md note.
- Encoders throw `BulletinError` for any input they cannot send exactly (see design.md "Quantization"). Never clamp, mask or replace a value silently. The only allowed changes are the listed roundings and saturations.
- **The frame tag is not the identity of a bulletin.** It is 16 bits and it is `0x0000` for every unsigned bulletin. Compare bytes (`bytesEqual`), key stored state with `bulletinKey(bytes)`, and rebuild relay frames with `splitIntoFrames(bytes)`.
- Never show a bulletin from a `Reassembler` result without `decodeBulletin` and `checkSeal`. The reassembler's check is a 16-bit CRC and is not a security check.
- The `Reassembler` limits (32 sets, 3 payloads per index, 512 combinations) and `MAX_BULLETIN_BYTES` (768) bound memory and CPU for hostile input. Do not raise them without running `FC_RUNS=20 npx vitest run tests/core.pbt.test.ts`.
- A valid seal does not prove freshness: a recorded bulletin replays until it expires. Show the issue time and `isExpired`.
- `.kiro/specs/core-verification/design.md` holds the byte layout, limits and threat model. Keep it in step with the code.
