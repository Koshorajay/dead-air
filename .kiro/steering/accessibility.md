---
inclusion: fileMatch
fileMatchPattern: "src/{ghostlight,station,landing,shared/ui}/**"
---

# Accessibility rules

- Text contrast at least WCAG AA; bulletin content aims for AAA. Never use colour alone for
  meaning: pair it with an icon and words (seal states, severity, inside/outside the zone).
- Every animation must respect `prefers-reduced-motion` (base.css already enforces this globally).
- Touch targets ≥ 44 px. Primary actions reachable with one thumb.
- Icons are decorative (`aria-hidden`); the text next to them carries the meaning.
- Live regions announce reception progress and new bulletins.
- Arabic is right-to-left: set `dir` from `langInfo(lang).dir` on any container showing bulletin text.
- "Read aloud" must read the same facts the screen shows, in the selected language.
