# Core verification: implementation tasks

Status: all tasks done. Deviations from the plan:
- Task 3 ran against unchanged code except two read-only additions: the `MAX_BULLETIN_BYTES` constant and `Reassembler.pending`.
- Task 4 and 5 ran as a loop (run, record the shrunk counterexample, fix, run again), because fast-check stops at the first failure of each property and the first failures hid others. 12 findings, F1 to F12, in `design.md`.
- Two of my own first fixes were wrong and are kept as regression tests: the first `pointInPolygon` fix broke points on the far side of the planet (F9a), and the first `Reassembler` fix (separate sets per tag) could not complete a bulletin whose frames equal another's (F7b). The final `Reassembler` keeps up to 3 payloads per index and searches for a combination that matches the tag.
- The first lone-surrogate property was vacuous: fast-check's `'binary'` unit never produces one. The generator was rewritten and the property then found F12.
- 5.5 changed `src/ghostlight/main.ts` (identity by bytes). That is UI code and has no automated test; `bulletinKey` and the collision it avoids do (F7c).
- Mutation check by hand (not automated): breaking the signature check, the issuer lookup, the CRC check, the tag check and the antimeridian wrap each makes at least one property fail. Replace the tag check with `return bytes` and the new corrupted-frame property fails too.

Order matters. Every task leaves `npm test`, `npm run typecheck` and `npm run build` green,
except in tasks 3 and 4 where a new property is first written to fail.
Requirement numbers refer to `requirements.md`.

- [x] 1. Spec
  - [x] 1.1 Write `requirements.md` and `design.md`. (Part A, Part B, Part C)
  - [x] 1.2 Probe the suspected gaps on the unchanged code and record the results in the PR.

- [x] 2. Generators
  - [x] 2.1 `tests/core-arb.ts`: valid bulletins (origin anywhere, antimeridian, poles, up to 24 zone points, 12 places, 12 messages, every parameter kind, Unicode labels), arbitrary bytes, structured near-valid bytes, polygons with boundary points. (Part C 1)
  - [x] 2.2 A reference model `expectedAfterRoundTrip(bulletin)` in the same file that applies only the rules in B1.2.

- [x] 3. Properties, written against the unchanged code
  - [x] 3.1 Codec: round trip or `BulletinError`; deterministic size; only `BulletinError` thrown. (C1, C2, B1)
  - [x] 3.2 Frames: any order and duplicates; incomplete while missing; interleaving with different tags; interleaving with equal tags; `parseFrame` and `push` never throw; bounded memory. (C3, C4, C5, B4)
  - [x] 3.3 Decoder fuzz: random bytes, bit-flipped and truncated valid bytes, valid-CRC hostile bodies; returns or `DecodeError`, within a time budget. (C5, B2.2, B3)
  - [x] 3.4 Seal: every single-bit flip is not `sealed`; any other key is `broken`; unknown issuer is `broken`; signature of another bulletin is `broken`. (C6, C7)
  - [x] 3.5 Geo: inside versus distance; longitude-shift invariance; centroid; bearing range. (C8, B5)
  - [x] 3.6 CRC: known vector, residue, single-bit sensitivity. (C9)

- [x] 4. Run them. For every counterexample:
  - [x] 4.1 Copy the shrunk input into `tests/core.regressions.test.ts` as a named test.
  - [x] 4.2 Decide: bug (fix it) or a wrong property (fix the property and say why in the PR).
  - [x] 4.3 Fix the code, in the smallest change that does not alter the byte layout. If the layout had to change, bump `BULLETIN_VERSION` (not needed).

- [x] 5. Fixes, one commit-sized change each, each with its regression test passing
  - [x] 5.1 Encoder validation and `BulletinError` for every bad input; size limit (B1)
  - [x] 5.2 Strict UTF-8, BOM kept, linear truncation (B2)
  - [x] 5.3 Decoder range check and latitude clamp (B3)
  - [x] 5.4 `Reassembler` sets, caps and collision handling; `splitIntoFrames` integer check (B4, B1.4)
  - [x] 5.5 Ghostlight uses `bulletinKey`, `bytesEqual` and `splitIntoFrames` for identity, "same bulletin" and relay (B4.6)
  - [x] 5.6 Geo: dateline-safe `pointInPolygon`, boundary rule (B5)

- [x] 6. Docs and automation
  - [x] 6.1 Fill in "Findings" in `design.md`.
  - [x] 6.2 Update `.kiro/hooks/wire-format-guard.kiro.hook` and `acoustic-regression.kiro.hook`.
  - [x] 6.3 Update `.kiro/steering/security.md` and `tech.md`.
  - [x] 6.4 Add "Core verification" to `README.md`.

- [x] 7. Release
  - [x] 7.1 `npm test`, `npm run typecheck`, `npm run build` green. Run the properties once with `FC_RUNS=5000`.
  - [x] 7.2 Commit to `feat/core-pbt`, push, open the pull request against `main` with: every bug found, what was verified, what was not.
