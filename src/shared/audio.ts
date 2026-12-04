import type { Modem, Speed } from './ggwave';

export interface BroadcastAudio {
  samples: Float32Array;
  sampleRate: number;
  /** Where each frame sits in the audio, in seconds (repeats included). */
  frameSpans: { index: number; start: number; end: number }[];
  seconds: number;
}

export interface BroadcastOptions {
  gapSec?: number;
  leadSec?: number;
  tailSec?: number;
  repeats?: number;
  volume?: number;
}

/** Encode frames into one continuous audio clip with short silences between frames. */
export function buildBroadcast(modem: Modem, frames: Uint8Array[], speed: Speed, opts: BroadcastOptions = {}): BroadcastAudio {
  const { gapSec = 0.45, leadSec = 0.3, tailSec = 0.4, repeats = 1, volume = 60 } = opts;
  const sr = modem.sampleRate;
  const encoded = frames.map((f) => modem.encode(f, speed, volume));
  const gap = Math.round(gapSec * sr);
  const lead = Math.round(leadSec * sr);
  const tail = Math.round(tailSec * sr);
  const perPass = encoded.reduce((n, e) => n + e.length + gap, 0);
  const samples = new Float32Array(lead + perPass * repeats + tail);
  const frameSpans: BroadcastAudio['frameSpans'] = [];
  let pos = lead;
  for (let r = 0; r < repeats; r++) {
    encoded.forEach((e, index) => {
      samples.set(e, pos);
      frameSpans.push({ index, start: pos / sr, end: (pos + e.length) / sr });
      pos += e.length + gap;
    });
  }
  return { samples, sampleRate: sr, frameSpans, seconds: samples.length / sr };
}

/** 16-bit PCM mono WAV, ready to hand to a radio station. */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  data.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  str(36, 'data');
  data.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

export interface Playback {
  stop(): void;
  done: Promise<void>;
  /** AudioContext time when playback started. */
  startedAt: number;
}

export function playSamples(ctx: AudioContext, samples: Float32Array, sampleRate: number, destination?: AudioNode): Playback {
  const buffer = ctx.createBuffer(1, samples.length, sampleRate);
  buffer.getChannelData(0).set(samples);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(destination ?? ctx.destination);
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  src.onended = () => finish();
  const startedAt = ctx.currentTime;
  src.start();
  return {
    stop: () => {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      finish();
    },
    done,
    startedAt,
  };
}

/** Speak text with the device's built-in voices. Resolves when done (or if speech is unavailable). */
export function speak(text: string, lang: string, rate = 0.95): Promise<void> {
  return new Promise((resolve) => {
    if (typeof speechSynthesis === 'undefined' || !text.trim()) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase().slice(0, 2)));
    if (voice) u.voice = voice;
    const timer = setTimeout(resolve, 4000 + text.length * 120);
    u.onend = u.onerror = () => {
      clearTimeout(timer);
      resolve();
    };
    speechSynthesis.speak(u);
  });
}

export function hasVoiceFor(lang: string): boolean {
  if (typeof speechSynthesis === 'undefined') return false;
  return speechSynthesis.getVoices().some((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase().slice(0, 2)));
}
