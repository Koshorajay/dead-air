// A bulletin is too big for one ggwave transmission, so it is split into numbered
// frames. Frames can arrive in any order, across repeated broadcasts.
//
// Frame layout: u8 magic (0xDA) · u16 tag (CRC-16 of the whole bulletin) · u8 index<<4 | (total-1) · data…

import { concatBytes } from './bytes';
import { crc16 } from './crc';

export const FRAME_MAGIC = 0xda;
export const FRAME_HEADER_BYTES = 4;
export const MAX_FRAMES = 16;
export const DEFAULT_FRAME_BYTES = 52;
export const MAX_FRAME_BYTES = 140; // ggwave's variable-length payload limit

export interface Frame {
  tag: number;
  index: number;
  total: number;
  data: Uint8Array;
}

export function splitIntoFrames(bulletin: Uint8Array, frameBytes = DEFAULT_FRAME_BYTES): Uint8Array[] {
  if (frameBytes <= FRAME_HEADER_BYTES || frameBytes > MAX_FRAME_BYTES) throw new RangeError(`Frame size must be ${FRAME_HEADER_BYTES + 1}..${MAX_FRAME_BYTES}`);
  if (bulletin.length === 0) throw new RangeError('Nothing to send');
  const chunk = frameBytes - FRAME_HEADER_BYTES;
  const total = Math.ceil(bulletin.length / chunk);
  if (total > MAX_FRAMES) throw new RangeError(`Bulletin too large: needs ${total} frames (max ${MAX_FRAMES})`);
  const tag = crc16(bulletin);
  return Array.from({ length: total }, (_, i) => {
    const data = bulletin.subarray(i * chunk, (i + 1) * chunk);
    return concatBytes(new Uint8Array([FRAME_MAGIC, tag >>> 8, tag & 0xff, (i << 4) | (total - 1)]), data);
  });
}

export function parseFrame(raw: Uint8Array): Frame | null {
  if (raw.length <= FRAME_HEADER_BYTES || raw[0] !== FRAME_MAGIC) return null;
  const tag = (raw[1] << 8) | raw[2];
  const index = raw[3] >> 4;
  const total = (raw[3] & 0x0f) + 1;
  if (index >= total) return null;
  return { tag, index, total, data: raw.slice(FRAME_HEADER_BYTES) };
}

export interface FrameProgress {
  tag: number;
  total: number;
  received: boolean[];
  count: number;
  /** False when this frame was already received earlier (e.g. from a repeat). */
  isNew: boolean;
  /** The reassembled bulletin bytes, once every frame is in and the tag checks out. */
  complete?: Uint8Array;
}

interface PartialSet {
  total: number;
  parts: (Uint8Array | undefined)[];
  updated: number;
}

export class Reassembler {
  private readonly sets = new Map<number, PartialSet>();

  constructor(private readonly maxAgeMs = 60 * 60 * 1000) {}

  push(raw: Uint8Array, now = Date.now()): FrameProgress | null {
    const f = parseFrame(raw);
    if (!f) return null;
    this.prune(now);

    let set = this.sets.get(f.tag);
    if (!set || set.total !== f.total) {
      set = { total: f.total, parts: new Array<Uint8Array | undefined>(f.total).fill(undefined), updated: now };
      this.sets.set(f.tag, set);
    }
    const isNew = set.parts[f.index] === undefined;
    set.parts[f.index] = f.data;
    set.updated = now;

    const received = set.parts.map((p) => p !== undefined);
    const count = received.filter(Boolean).length;
    const progress: FrameProgress = { tag: f.tag, total: f.total, received, count, isNew };

    if (count === set.total) {
      const bytes = concatBytes(...(set.parts as Uint8Array[]));
      if (crc16(bytes) === f.tag) {
        progress.complete = bytes;
      } else {
        // Two different bulletins collided on a tag, or a frame was corrupted: start over.
        this.sets.delete(f.tag);
        progress.received = received.map(() => false);
        progress.count = 0;
      }
    }
    return progress;
  }

  reset(): void {
    this.sets.clear();
  }

  private prune(now: number): void {
    for (const [tag, set] of this.sets) if (now - set.updated > this.maxAgeMs) this.sets.delete(tag);
  }
}
