---
inclusion: fileMatch
fileMatchPattern: "src/shared/{seal,bulletin,frames,bytes,crc}.ts"
---

# Security rules for the seal and the wire format

- Treat every received byte as hostile. Decoders must throw `DecodeError` on anything malformed;
  they must never crash, hang or allocate unbounded memory on random input.
- The signature covers the whole body **and** its CRC. Never verify a subset.
- A seal is `sealed` only if the issuer is in `TRUSTED_ISSUERS` **and** the signature verifies.
  Unknown issuer → `broken`. No signature → `unsigned`. Never upgrade these states in the UI.
- Relayed copies ("Pass it on") must be byte-identical to what was received, so seals survive.
- The demo secret key is public by design. Never present it as production key material.
