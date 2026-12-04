// Echo through the real modem, without a microphone: packet → audio (x2) → noise → decode → collector.
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyPayload, encodeEcho, type EchoPacket } from '../src/shared/echo';
import { EchoLog } from '../src/shared/echo-log';
import { collectPayload } from '../src/shared/echo-collector';
import { ECHO_SPEED, buildEchoClip } from '../src/shared/echo-tx';
import { Reassembler, splitIntoFrames } from '../src/shared/frames';
import { Modem } from '../src/shared/ggwave';

const SR = 48000;
const packet: EchoPacket = { status: 'rescue', household: 4, id: 0x0a1b2c, minutesSinceBulletin: 37, drill: true, location: { lat: 35.595, lon: -82.551 } };

function noisy(samples: Float32Array, level: number): Float32Array {
  let seed = 4242;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  return samples.map((s) => s + rand() * level);
}

function concat(parts: Float32Array[], gapSamples: number): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length + gapSamples, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length + gapSamples;
  }
  return out;
}

// ggwave instances live in WASM memory and are never freed, so share one sender and one receiver.
let txShared: Modem;
let rxShared: Modem;

describe('echo acoustic loopback', () => {
  beforeAll(async () => {
    txShared = await Modem.create(SR);
    rxShared = await Modem.create(SR);
  });

  it('decodes a packet sent twice, and counts it once', async () => {
    const tx = txShared;
    const bytes = encodeEcho(packet);
    const clip = buildEchoClip(tx, bytes);
    const audio = noisy(concat([clip, clip], SR * 2), 0.08);
    const rx = rxShared;
    const log = new EchoLog();
    const results = rx.decodeAll(audio).map((p) => collectPayload(p, log, 1000));
    expect(results).toEqual(['added', 'duplicate']);
    expect(log.list()[0]).toMatchObject({ id: packet.id, status: 'rescue', household: 4, drill: true, heard: 2 });
    console.info(`echo ${bytes.length} B, ${(clip.length / SR).toFixed(2)} s of audio per send at "${ECHO_SPEED}"`);
  });

  it('works without a location (10 bytes)', async () => {
    const tx = txShared;
    const bytes = encodeEcho({ ...packet, location: null });
    const clip = buildEchoClip(tx, bytes);
    const rx = rxShared;
    const got = rx.decodeAll(noisy(clip, 0.05));
    expect(got).toEqual([bytes]);
    console.info(`echo ${bytes.length} B (no location), ${(clip.length / SR).toFixed(2)} s of audio per send`);
  });

  it('routes bulletin frames and Echo packets from the same audio correctly', async () => {
    const tx = txShared;
    const bulletin = Uint8Array.from({ length: 100 }, (_, i) => (i * 13 + 5) & 0xff);
    const frames = splitIntoFrames(bulletin).map((f) => tx.encode(f, 'fast'));
    const echo = buildEchoClip(tx, encodeEcho(packet));
    const audio = noisy(concat([frames[0], echo, frames[1], frames[2]], SR / 2), 0.05);

    const rx = rxShared;
    const log = new EchoLog();
    const reassembler = new Reassembler();
    let complete: Uint8Array | undefined;
    for (const payload of rx.decodeAll(audio)) {
      const kind = classifyPayload(payload).kind;
      if (kind === 'bulletin') complete = reassembler.push(payload)?.complete ?? complete;
      else collectPayload(payload, log, 1);
    }
    expect(complete).toEqual(bulletin);
    expect(log.size).toBe(1);
  });
});
