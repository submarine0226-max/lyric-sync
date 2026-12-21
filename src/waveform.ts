import { formatTime } from './lyrics/formats';
import type { Entry } from './lyrics/model';

/** Loudness outline of a song: the lowest and highest sample in each slice of time. */
export interface Peaks {
  perSecond: number;
  duration: number;
  min: Float32Array;
  max: Float32Array;
}

/** Mixes the channels down and keeps one min/max pair per slice. */
export function computePeaks(channels: Float32Array[], sampleRate: number, perSecond = 100): Peaks {
  const length = channels[0]?.length ?? 0;
  const buckets = Math.ceil((length / sampleRate) * perSecond);
  const min = new Float32Array(buckets);
  const max = new Float32Array(buckets);
  const size = sampleRate / perSecond;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * size);
    const to = Math.min(length, Math.floor((b + 1) * size));
    let lo = 0;
    let hi = 0;
    for (let i = from; i < to; i++) {
      let v = 0;
      for (const channel of channels) v += channel[i];
      v /= channels.length;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo;
    max[b] = hi;
  }
  return { perSecond, duration: length / sampleRate, min, max };
}

/** Decodes a music file inside the browser. Nothing is uploaded. */
export async function decodePeaks(file: File): Promise<Peaks> {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    return computePeaks(channels, buffer.sampleRate);
  } finally {
    void context.close();
  }
}

interface Marker { entry: number; word: number | null; time: number }

export interface WaveformHooks {
  getTime(): number;
  isPlaying(): boolean;
  getEntries(): Entry[];
  seek(time: number): void;
  /** Called while a marker is dragged. `word` is null for a whole line. */
  onMove(entry: number, word: number | null, time: number): void;
  /** Called once when the drag ends. */
  onDrop(): void;
}

const SPANS = [4, 6, 10, 15, 20, 30, 45, 60];
const HIT = 7;
const WORD_ZONE = 0.68;

const COLORS = {
  wave: 'rgba(122, 179, 255, 0.55)',
  waveDone: 'rgba(122, 179, 255, 0.9)',
  grid: 'rgba(255, 255, 255, 0.06)',
  label: '#8b929c',
  line: '#3182f6',
  lineHot: '#7ab3ff',
  gap: 'rgba(255, 255, 255, 0.35)',
  word: '#ffd158',
  playhead: '#ffffff',
  chip: 'rgba(16, 16, 20, 0.85)',
  text: '#f2f4f6',
};

/** Draws the waveform around the playhead with a draggable marker for every line and word. */
export class WaveformView {
  peaks: Peaks | null = null;
  private span = 10;
  private start = 0;
  private freeUntil = 0;
  private drag: { marker: Marker | null; x: number; start: number; moved: boolean } | null = null;
  private hover: Marker | null = null;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly hooks: WaveformHooks) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', () => { this.drag = null; });
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.hover = null; });
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
  }

  zoom(direction: 1 | -1) {
    const i = SPANS.indexOf(this.span);
    const next = SPANS[Math.max(0, Math.min(SPANS.length - 1, i - direction))];
    const center = this.start + this.span / 2;
    this.span = next;
    this.start = Math.max(0, center - next / 2);
  }

  private get width() { return this.canvas.clientWidth; }
  private get height() { return this.canvas.clientHeight; }
  private timeAt(x: number) { return this.start + (x / this.width) * this.span; }
  private xAt(time: number) { return ((time - this.start) / this.span) * this.width; }

  private markers(): Marker[] {
    const list: Marker[] = [];
    this.hooks.getEntries().forEach((entry, i) => {
      list.push({ entry: i, word: null, time: entry.time });
      entry.words?.forEach((w, j) => { if (j > 0 && w.time !== null) list.push({ entry: i, word: j, time: w.time }); });
    });
    return list;
  }

  /** Word ticks sit in the lower part of the strip, so lines and words can be told apart. */
  private hit(x: number, y: number): Marker | null {
    const words = y > this.height * WORD_ZONE;
    let best: Marker | null = null;
    let bestDistance = HIT;
    for (const m of this.markers()) {
      if ((m.word !== null) !== words) continue;
      const d = Math.abs(this.xAt(m.time) - x);
      if (d <= bestDistance) { best = m; bestDistance = d; }
    }
    return best;
  }

  private point(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private down(e: PointerEvent) {
    const { x, y } = this.point(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { marker: this.hit(x, y), x, start: this.start, moved: false };
  }

  private move(e: PointerEvent) {
    const { x, y } = this.point(e);
    if (!this.drag) {
      this.hover = this.hit(x, y);
      this.canvas.style.cursor = this.hover ? 'ew-resize' : 'pointer';
      return;
    }
    if (Math.abs(x - this.drag.x) > 3) this.drag.moved = true;
    if (!this.drag.moved) return;
    if (this.drag.marker) {
      const time = Math.max(0, this.timeAt(x));
      this.drag.marker.time = time;
      this.hooks.onMove(this.drag.marker.entry, this.drag.marker.word, time);
    } else {
      // Dragging empty space scrolls the view and pauses following for a moment.
      this.start = Math.max(0, this.drag.start - ((x - this.drag.x) / this.width) * this.span);
      this.freeUntil = performance.now() + 4000;
      this.canvas.style.cursor = 'grabbing';
    }
  }

  private up(e: PointerEvent) {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.marker && drag.moved) this.hooks.onDrop();
    else if (!drag.moved) this.hooks.seek(Math.max(0, this.timeAt(this.point(e).x)));
    this.canvas.style.cursor = 'pointer';
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { this.zoom(e.deltaY < 0 ? 1 : -1); return; }
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    this.start = Math.max(0, this.start + (delta / this.width) * this.span);
    this.freeUntil = performance.now() + 4000;
  }

  /** Keeps the playhead in view: it pages ahead while playing and jumps to it after a seek. */
  private follow(time: number) {
    if (this.drag || performance.now() < this.freeUntil) return;
    const left = this.start + this.span * 0.1;
    const right = this.start + this.span * (this.hooks.isPlaying() ? 0.85 : 1);
    if (time < left || time > right) this.start = Math.max(0, time - this.span * 0.25);
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = this.width;
    const h = this.height;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const time = this.hooks.getTime();
    this.follow(time);

    // Seconds grid with a label every few seconds.
    const every = this.span <= 6 ? 1 : this.span <= 20 ? 2 : this.span <= 45 ? 5 : 10;
    ctx.font = '500 10px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'bottom';
    for (let s = Math.floor(this.start); s <= this.start + this.span; s++) {
      const x = Math.round(this.xAt(s)) + 0.5;
      ctx.fillStyle = COLORS.grid;
      ctx.fillRect(x, 0, 1, h);
      if (s % every === 0) {
        ctx.fillStyle = COLORS.label;
        ctx.fillText(formatTime(s).slice(0, 5), x + 3, h - 2);
      }
    }

    // Waveform: one bar per pixel column, already-played part brighter.
    const mid = h * 0.45;
    const amp = h * 0.4;
    if (this.peaks) {
      const { min, max, perSecond } = this.peaks;
      for (let x = 0; x < w; x++) {
        const from = Math.floor(this.timeAt(x) * perSecond);
        const to = Math.max(from + 1, Math.floor(this.timeAt(x + 1) * perSecond));
        let lo = 0;
        let hi = 0;
        for (let b = Math.max(0, from); b < Math.min(min.length, to); b++) {
          if (min[b] < lo) lo = min[b];
          if (max[b] > hi) hi = max[b];
        }
        if (hi === lo) continue;
        ctx.fillStyle = this.timeAt(x) < time ? COLORS.waveDone : COLORS.wave;
        ctx.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
      }
    } else {
      ctx.fillStyle = COLORS.grid;
      ctx.fillRect(0, mid, w, 1);
    }

    // Line, gap and word markers.
    const entries = this.hooks.getEntries();
    const dragged = this.drag?.moved ? this.drag.marker : null;
    const isHot = (entry: number, word: number | null) =>
      [dragged, this.hover].some((m) => m && m.entry === entry && m.word === word);
    ctx.font = '600 12px Pretendard, sans-serif';
    ctx.textBaseline = 'middle';
    entries.forEach((entry, i) => {
      entry.words?.forEach((word, j) => {
        if (j === 0 || word.time === null) return;
        const x = this.xAt(word.time);
        if (x < -2 || x > w + 2) return;
        ctx.fillStyle = COLORS.word;
        const hot = isHot(i, j);
        ctx.fillRect(Math.round(x) - (hot ? 1 : 0), h * WORD_ZONE, hot ? 3 : 2, h * (1 - WORD_ZONE) - 14);
      });
      const x = this.xAt(entry.time);
      if (x < -200 || x > w + 2) return;
      const hot = isHot(i, null);
      if (!entry.text) {
        ctx.fillStyle = COLORS.gap;
        for (let y = 0; y < h - 14; y += 6) ctx.fillRect(Math.round(x), y, 1, 3);
        return;
      }
      ctx.fillStyle = hot ? COLORS.lineHot : COLORS.line;
      ctx.fillRect(Math.round(x) - (hot ? 1 : 0), 0, hot ? 3 : 2, h - 14);
      // Label chip, clipped before the next line's marker.
      const next = entries.slice(i + 1).find((e) => e.time > entry.time);
      const room = Math.min(220, (next ? this.xAt(next.time) : w) - x - 8);
      if (room < 24) return;
      let label = entry.text;
      while (label.length > 1 && ctx.measureText(label).width > room - 12) label = label.slice(0, -1);
      if (label !== entry.text) label = label.slice(0, -1) + '…';
      const chipW = ctx.measureText(label).width + 12;
      ctx.fillStyle = COLORS.chip;
      ctx.fillRect(x + 2, 4, chipW, 20);
      ctx.fillStyle = hot ? COLORS.lineHot : COLORS.text;
      ctx.fillText(label, x + 8, 14);
    });

    // Playhead.
    const px = this.xAt(time);
    if (px >= 0 && px <= w) {
      ctx.fillStyle = COLORS.playhead;
      ctx.fillRect(Math.round(px), 0, 1.5, h);
    }
  }
}
