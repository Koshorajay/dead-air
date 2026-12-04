---
inclusion: fileMatch
fileMatchPattern: "src/shared/{seal,bulletin,frames,bytes,crc,echo,echo-log,echo-collector,echo-tx}.ts"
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
