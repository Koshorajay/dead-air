// Canvas visuals: a phosphor waterfall (spectrogram) and TV-static noise.
import { prefersReducedMotion } from './dom';

function fitCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return canvas.getContext('2d', { alpha: true })!;
}

/** Scrolling spectrogram of the ggwave band (~1–7 kHz), drawn in phosphor green. */
export class Waterfall {
  private raf = 0;
  private analyser: AnalyserNode | null = null;
  private data = new Uint8Array(0);
  private last = 0;
  private readonly buffer = document.createElement('canvas');

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly opts: { minHz?: number; maxHz?: number; hue?: [number, number, number] } = {},
  ) {}

  setSource(analyser: AnalyserNode | null): void {
    this.analyser = analyser;
    if (analyser) {
      // Wide dB window so strong FSK tones don't saturate and drown their neighbours.
      analyser.minDecibels = -95;
      analyser.maxDecibels = -5;
      analyser.smoothingTimeConstant = 0;
      this.data = new Uint8Array(analyser.frequencyBinCount);
    }
  }

  start(): void {
    if (this.raf) return;
    const loop = (ts: number) => {
      this.raf = requestAnimationFrame(loop);
      if (ts - this.last < 33) return;
      this.last = ts;
      this.draw();
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  clear(): void {
    const ctx = fitCanvas(this.canvas);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private draw(): void {
    const ctx = fitCanvas(this.canvas);
    const { width: w, height: h } = this.canvas;
    const step = Math.max(1, Math.round(w / 220));
    // Scroll left through a buffer: drawing a transparent canvas onto itself would composite
    // old traces over new ones and smear them into long lines.
    const buf = this.buffer;
    if (buf.width !== w || buf.height !== h) {
      buf.width = w;
      buf.height = h;
    }
    const bctx = buf.getContext('2d')!;
    bctx.clearRect(0, 0, w, h);
    bctx.drawImage(this.canvas, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(buf, -step, 0);
    const a = this.analyser;
    if (!a) return;
    a.getByteFrequencyData(this.data);
    const nyquist = a.context.sampleRate / 2;
    const lo = Math.floor(((this.opts.minHz ?? 1000) / nyquist) * this.data.length);
    const hi = Math.ceil(((this.opts.maxHz ?? 7000) / nyquist) * this.data.length);
    const [r, g, b] = this.opts.hue ?? [109, 255, 179];
    const bins = hi - lo;
    // Normalise per column so the FSK tones show as distinct traces instead of a solid block.
    let colMax = 0;
    for (let i = lo; i <= hi; i++) colMax = Math.max(colMax, this.data[i]);
    const floor = Math.max(90, colMax * 0.86);
    for (let y = 0; y < h; y++) {
      const v = this.data[hi - Math.floor((y / h) * bins)];
      if (v < floor) continue;
      const alpha = Math.min(1, 0.3 + ((v - floor) / Math.max(1, colMax - floor)) * 0.7);
      ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.fillRect(w - step, y, step, 1);
    }
  }
}

/** Low-resolution animated static, for the "signal from the void" moments. */
export class StaticNoise {
  private raf = 0;
  private last = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly density = 1,
  ) {}

  start(): void {
    if (this.raf) return;
    if (prefersReducedMotion()) {
      this.frame();
      return;
    }
    const loop = (ts: number) => {
      this.raf = requestAnimationFrame(loop);
      if (ts - this.last < 70) return;
      this.last = ts;
      this.frame();
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private frame(): void {
    const w = 120;
    const h = Math.max(1, Math.round((w * this.canvas.clientHeight) / Math.max(1, this.canvas.clientWidth)));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.canvas.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() < this.density ? Math.random() * 255 : 0;
      img.data[i] = v * 0.75;
      img.data[i + 1] = v;
      img.data[i + 2] = v * 0.85;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
}
