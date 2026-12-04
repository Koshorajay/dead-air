import { describe, expect, it } from 'vitest';
import { Reassembler, parseFrame, splitIntoFrames } from '../src/shared/frames';

const bulletin = Uint8Array.from({ length: 170 }, (_, i) => (i * 31 + 7) & 0xff);
const other = Uint8Array.from({ length: 90 }, (_, i) => (i * 13 + 99) & 0xff);

describe('frames', () => {
  it('reassembles frames in order', () => {
    const r = new Reassembler();
    const frames = splitIntoFrames(bulletin);
    let last;
    for (const f of frames) last = r.push(f);
    expect(last?.complete).toEqual(bulletin);
  });

  it('reassembles frames out of order, with duplicates', () => {
    const r = new Reassembler();
    const frames = splitIntoFrames(bulletin);
    const order = [3, 0, 3, 2, 0, 1];
    let done: Uint8Array | undefined;
    for (const i of order) done = r.push(frames[i])?.complete ?? done;
    expect(done).toEqual(bulletin);
  });

  it('fills a missing frame from a repeated broadcast', () => {
    const r = new Reassembler();
    const frames = splitIntoFrames(bulletin);
    frames.slice(1).forEach((f) => expect(r.push(f)?.complete).toBeUndefined());
    expect(r.push(frames[0])?.complete).toEqual(bulletin);
  });

  it('keeps two interleaved bulletins apart', () => {
    const r = new Reassembler();
    const a = splitIntoFrames(bulletin);
    const b = splitIntoFrames(other);
    const results: Uint8Array[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      for (const f of [a[i], b[i]]) {
        if (!f) continue;
        const done = r.push(f)?.complete;
        if (done) results.push(done);
      }
    }
    expect(results).toContainEqual(bulletin);
    expect(results).toContainEqual(other);
  });

  it('ignores noise that is not a frame', () => {
    expect(parseFrame(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull();
    // index 5 of a 3-frame bulletin is impossible
    expect(new Reassembler().push(new Uint8Array([0xda, 0, 0, 0x52, 1]))).toBeNull();
  });
});
