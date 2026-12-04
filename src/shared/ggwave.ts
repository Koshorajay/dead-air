// Thin wrapper around ggwave (data-over-sound, FSK + Reed-Solomon) by Georgi Gerganov.

import factory, { type GgwaveModule } from 'ggwave';

let modulePromise: Promise<GgwaveModule> | null = null;

export function loadGgwave(): Promise<GgwaveModule> {
  modulePromise ??= factory({ print: () => {}, printErr: () => {} }).then((gg) => {
    gg.disableLog();
    return gg;
  });
  return modulePromise;
}

export type Speed = 'normal' | 'fast' | 'fastest';
export const SPEEDS: Speed[] = ['normal', 'fast', 'fastest'];
export const MAX_PAYLOAD_BYTES = 140;

const PROTOCOL_NAME: Record<Speed, string> = {
  normal: 'GGWAVE_PROTOCOL_AUDIBLE_NORMAL',
  fast: 'GGWAVE_PROTOCOL_AUDIBLE_FAST',
  fastest: 'GGWAVE_PROTOCOL_AUDIBLE_FASTEST',
};

/** One ggwave instance at a fixed sample rate. Use separate modems for sending and receiving. */
export class Modem {
  private constructor(
    private readonly gg: GgwaveModule,
    private readonly instance: number,
    readonly sampleRate: number,
  ) {}

  static async create(sampleRate: number): Promise<Modem> {
    const gg = await loadGgwave();
    const params = gg.getDefaultParameters();
    params.sampleRateInp = sampleRate;
    params.sampleRateOut = sampleRate;
    return new Modem(gg, gg.init(params), sampleRate);
  }

  /** Turn up to 140 bytes into float32 audio samples. */
  encode(payload: Uint8Array, speed: Speed = 'fast', volume = 60): Float32Array {
    if (payload.length === 0 || payload.length > MAX_PAYLOAD_BYTES) {
      throw new RangeError(`Payload must be 1..${MAX_PAYLOAD_BYTES} bytes`);
    }
    const view = this.gg.encode(this.instance, payload, this.gg.ProtocolId[PROTOCOL_NAME[speed]], volume);
    const copy = new Int8Array(view); // copy out of WASM memory before the next call reuses it
    return new Float32Array(copy.buffer, 0, copy.byteLength >> 2);
  }

  /** Feed audio samples (any chunk size). Returns a payload when one finishes decoding. */
  decode(samples: Float32Array): Uint8Array | null {
    const bytes = new Int8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    const view = this.gg.decode(this.instance, bytes);
    if (!view || view.length === 0) return null;
    return Uint8Array.from(view, (x) => x & 0xff);
  }

  /** Decode a whole recording, feeding it in microphone-sized chunks. */
  decodeAll(samples: Float32Array, chunk = 1024): Uint8Array[] {
    const out: Uint8Array[] = [];
    const buf = new Float32Array(chunk);
    for (let off = 0; off < samples.length + this.sampleRate; off += chunk) {
      buf.fill(0);
      if (off < samples.length) buf.set(samples.subarray(off, Math.min(off + chunk, samples.length)));
      const res = this.decode(buf);
      if (res) out.push(res);
    }
    return out;
  }
}
