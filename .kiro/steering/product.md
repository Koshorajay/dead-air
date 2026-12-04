---
inclusion: always
---

# DEAD AIR — product

DEAD AIR sends emergency bulletins (danger zone, shelters, instructions) as ~20 seconds of
modem sound that any radio, loudspeaker or phone can carry. **Ghostlight** (the phone app)
decodes the sound offline, checks the agency's seal and tells the person what to do, in their
own language, with an arrow to the nearest shelter. **Station** is the broadcaster console.

## Who it is for
- People in a disaster or internet shutdown with a phone but no signal (receivers).
- County emergency managers, community/public radio, amateur-radio emergency groups and
  shelter volunteers (broadcasters).

## Product rules (apply to every change)
1. **Ghostlight never needs the network** after the first load. No fetches in `src/ghostlight/**`
   or in shared code it imports. Maps are drawn locally (radar SVG), never tiles.
2. **Meaning, not words.** Messages travel as phrase codes; every phone renders them in its own
   language. Never send free text where a phrase code exists.
3. **Calm screen, spooky signal.** Eerie visuals (static, candles, scopes) are only for the signal
   layer. Bulletin content stays calm, large (≥18px body), high-contrast and plain-language.
4. **Act, don't just inform.** Every bulletin view answers: am I in danger, where do I go, what do I do.
5. **Trust is visible.** Always show the seal state (sealed / broken / not sealed). A broken seal
   must never look like a valid one.
6. **Drills are labelled.** If `drill` is set, every surface shows the drill banner.

7. **Echo is the way back, and it is anonymous.** Check-ins carry a status, a household size, an
   optional ~110 m location and a random id. Never a name or other personal data, never over the
   network. Collected check-ins are unverified.

## Tone
Short, direct, kind. Write instructions a stressed 12-year-old could follow.
