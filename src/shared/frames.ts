// A bulletin is too big for one ggwave transmission, so it is split into numbered
// frames. Frames can arrive in any order, across repeated broadcasts.
//
// Frame layout: u8 magic (0xDA) · u16 tag (CRC-16 of the whole bulletin) · u8 index<<4 | (total-1) · data…

import { bytesEqual, concatBytes } from './bytes';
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

/**
 * A 32-bit identity for a bulletin's bytes (FNV-1a), for keeping per-bulletin state such as an Echo id.
 * Not the frame tag: the tag is 16 bits and is 0 for every unsigned bulletin. Not a security check:
 * to decide whether two bulletins are the same, compare their bytes.
 */
export function bulletinKey(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
}

export function splitIntoFrames(bulletin: Uint8Array, frameBytes = DEFAULT_FRAME_BYTES): Uint8Array[] {
  if (!Number.isInteger(frameBytes) || frameBytes <= FRAME_HEADER_BYTES || frameBytes > MAX_FRAME_BYTES) throw new RangeError(`Frame size must be ${FRAME_HEADER_BYTES + 1}..${MAX_FRAME_BYTES}`);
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

/** One distinct payload seen at one index. `complete` caches the bulletin this payload was verified to belong to. */
interface Variant {
  data: Uint8Array;
  complete?: Uint8Array;
  /** The set version at which a search for this payload last failed, so one flood of repeats costs one search. */
  failedAt?: number;
}

/** All frames seen for one tag and frame count. */
interface PartialSet {
  tag: number;
  total: number;
  /** For each index, the distinct payloads seen, oldest first. */
  parts: Variant[][];
  updated: number;
  /** Grows each time a new payload is added anywhere in the set. */
  version: number;
}

/** Most partial sets held at once, so a flood of frames cannot grow memory without bound. */
export const MAX_SETS = 32;
/** Most distinct payloads kept per index. The tag is only 16 bits, so different bulletins can share one. */
export const MAX_VARIANTS = 3;
/** Most combinations of payloads tried when all indexes are covered. */
export const SEARCH_BUDGET = 512;

export class Reassembler {
  private sets: PartialSet[] = [];

  constructor(private readonly maxAgeMs = 60 * 60 * 1000) {}

  /**
   * Add one frame. The tag is only 16 bits, and for an unsigned bulletin it is always 0 (see design.md), so
   * frames of different bulletins can arrive under one tag. Every distinct payload seen at an index is kept
   * (up to MAX_VARIANTS). A bulletin is complete when some choice of one payload per index, which includes
   * this frame, has `crc16 === tag`.
   */
  push(raw: Uint8Array, now = Date.now()): FrameProgress | null {
    const f = parseFrame(raw);
    if (!f) return null;
    this.prune(now);

    let set = this.sets.find((s) => s.tag === f.tag && s.total === f.total);
    if (!set) {
      set = { tag: f.tag, total: f.total, parts: Array.from({ length: f.total }, () => []), updated: now, version: 0 };
      this.sets.push(set);
      if (this.sets.length > MAX_SETS) this.drop(this.sets.filter((s) => s !== set).reduce((a, b) => (b.updated < a.updated ? b : a)));
    }
    const slot = set.parts[f.index];
    let variant = slot.find((v) => bytesEqual(v.data, f.data));
    const isNew = slot.length === 0;
    if (!variant) {
      variant = { data: f.data };
      slot.push(variant);
      set.version++;
      if (slot.length > MAX_VARIANTS) slot.shift();
    }
    set.updated = now;

    const received = set.parts.map((p) => p.length > 0);
    const count = received.filter(Boolean).length;
    const progress: FrameProgress = { tag: f.tag, total: f.total, received, count, isNew };

    if (count === set.total) {
      if (!variant.complete && variant.failedAt !== set.version) {
        variant.complete = findMatch(set, f.index, variant);
        if (!variant.complete) variant.failedAt = set.version;
      }
      // With no match yet, every index is covered but the frames may belong to different bulletins
      // (or a corrupted frame is waiting for its repeat). Keep them: the next frame may complete one.
      if (variant.complete) progress.complete = variant.complete;
    }
    return progress;
  }

  /** Number of partial sets currently held (for tests and diagnostics). */
  get pending(): number {
    return this.sets.length;
  }

  reset(): void {
    this.sets = [];
  }

  private drop(set: PartialSet): void {
    this.sets = this.sets.filter((s) => s !== set);
  }

  private prune(now: number): void {
    this.sets = this.sets.filter((s) => now - s.updated <= this.maxAgeMs);
  }
}

/** Search for a choice of one payload per index, with `fixed` at `fixedIndex`, whose CRC equals the tag. Newest payloads first. */
function findMatch(set: PartialSet, fixedIndex: number, fixed: Variant): Uint8Array | undefined {
  const chosen = new Array<Uint8Array>(set.total);
  let budget = SEARCH_BUDGET;
  const walk = (i: number): Uint8Array | undefined => {
    if (i === set.total) {
      budget--;
      const bytes = concatBytes(...chosen);
      return crc16(bytes) === set.tag ? bytes : undefined;
    }
    const options = i === fixedIndex ? [fixed] : [...set.parts[i]].reverse();
    for (const v of options) {
      chosen[i] = v.data;
      const found = walk(i + 1);
      if (found || budget <= 0) return found;
    }
    return undefined;
  };
  return walk(0);
}
