// End to end without a microphone: bulletin → seal → frames → audio → decode → reassemble → verify.
import { describe, expect, it } from 'vitest';
import { buildBroadcast } from '../src/shared/audio';
import { decodeBulletin, encodeBulletin, encodeSignedPart } from '../src/shared/bulletin';
import { Reassembler, splitIntoFrames } from '../src/shared/frames';
import { Modem } from '../src/shared/ggwave';
import { demoBulletin } from '../src/shared/scenario';
import { DEMO_SECRET_KEY_HEX, checkSeal, signBytes } from '../src/shared/seal';

async function broadcastAndReceive(noise: number, speed: 'fast' | 'fastest') {
  const b = demoBulletin([35.5951, -82.5515], Date.UTC(2026, 11, 4, 14, 7));
  const sig = await signBytes(encodeSignedPart(b, true), DEMO_SECRET_KEY_HEX);
  const bytes = encodeBulletin(b, sig);
  const frames = splitIntoFrames(bytes);

  const tx = await Modem.create(48000);
  const audio = buildBroadcast(tx, frames, speed);

  // Deterministic white noise on top of the signal.
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const noisy = audio.samples.map((s) => s + rand() * noise);

  const rx = await Modem.create(48000);
  const r = new Reassembler();
  let complete: Uint8Array | undefined;
  for (const payload of rx.decodeAll(noisy)) complete = r.push(payload)?.complete ?? complete;
  return { complete, bytes, frames, seconds: audio.seconds };
}

describe('acoustic loopback', () => {
  it('decodes a sealed bulletin from clean audio', async () => {
    const { complete, bytes, frames, seconds } = await broadcastAndReceive(0, 'fast');
    expect(complete).toEqual(bytes);
    const status = await checkSeal(decodeBulletin(complete!));
    expect(status.state).toBe('sealed');
    console.info(`bulletin ${bytes.length} B in ${frames.length} frames, ${seconds.toFixed(1)} s of audio`);
  });

  it('survives background noise', async () => {
    const { complete, bytes } = await broadcastAndReceive(0.08, 'fast');
    expect(complete).toEqual(bytes);
  });
});
