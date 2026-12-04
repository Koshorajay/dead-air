// Sending an Echo packet: encode once, play twice, with random waits so phones in a crowd collide less.

import type { Modem, Speed } from './ggwave';

/** Random wait before the first send, in ms. */
export const ECHO_FIRST_DELAY_MS = [500, 3500] as const;
/** Random silence between the end of the first send and the start of the second, in ms. */
export const ECHO_REPEAT_GAP_MS = [2500, 6000] as const;
export const ECHO_SPEED: Speed = 'fast';

const between = ([lo, hi]: readonly [number, number], r: number) => Math.round(lo + (hi - lo) * Math.min(Math.max(r, 0), 1));

/** `random` returns [0, 1). Pure, so tests can check the ranges. */
export function echoSchedule(random: () => number): { firstDelayMs: number; gapMs: number } {
  return { firstDelayMs: between(ECHO_FIRST_DELAY_MS, random()), gapMs: between(ECHO_REPEAT_GAP_MS, random()) };
}

/** One transmission of the packet. Play the same clip twice so both sends are identical. */
export function buildEchoClip(modem: Modem, packet: Uint8Array, speed: Speed = ECHO_SPEED, volume = 60): Float32Array {
  const lead = new Float32Array(Math.round(0.15 * modem.sampleRate));
  const body = modem.encode(packet, speed, volume);
  const out = new Float32Array(lead.length + body.length + lead.length);
  out.set(body, lead.length);
  return out;
}
