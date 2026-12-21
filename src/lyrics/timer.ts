import { cloneEntry, splitWords, type Entry, type WordUnit } from './model';

/** People press a little after they hear the line start. */
export const REACTION_SECONDS = 0.15;

/** Collects one time per line while the song plays. */
export class LineTimer {
  private readonly stamps: Entry[];

  /** `initial` continues earlier work: its lines must be the first lines of `lines`. */
  constructor(readonly lines: string[], initial: Entry[] = []) {
    this.stamps = initial.map(cloneEntry);
  }

  get done() { return this.stamps.filter((s) => s.text).length; }
  get finished() { return this.done >= this.lines.length; }
  get current() { return this.stamps[this.stamps.length - 1]?.text ?? ''; }
  get next() { return this.lines[this.done] ?? ''; }
  get lastTime() { return this.stamps[this.stamps.length - 1]?.time ?? 0; }
  get entries(): Entry[] { return this.stamps.map(cloneEntry); }

  private add(time: number, text: string) {
    const last = this.stamps[this.stamps.length - 1]?.time ?? -0.01;
    this.stamps.push({ time: Math.max(last + 0.01, time - REACTION_SECONDS, 0), text });
  }
  tap(time: number) { if (!this.finished) this.add(time, this.next); }
  gap(time: number) { if (this.current) this.add(time, ''); }

  /** Removes the last press. Returns where to replay from, or null when there was nothing to undo. */
  undo(): number | null {
    const removed = this.stamps.pop();
    if (!removed) return null;
    const before = this.stamps[this.stamps.length - 1]?.time ?? 0;
    return Math.max(before, removed.time - 3);
  }

  /** Going back in the song forgets what was pressed after that point, so it can be redone. Returns whether anything was forgotten. */
  rewindTo(time: number): boolean {
    const before = this.stamps.length;
    while (this.stamps.length && this.stamps[this.stamps.length - 1].time > time + 0.5) this.stamps.pop();
    return this.stamps.length !== before;
  }

  /** Forgets line `index` and everything after it. Returns where to replay from. */
  restartFrom(index: number): number {
    let seen = 0;
    let cut = this.stamps.length;
    for (let i = 0; i < this.stamps.length; i++) {
      if (!this.stamps[i].text) continue;
      if (seen === index) { cut = i; break; }
      seen++;
    }
    const old = this.stamps[cut]?.time;
    this.stamps.length = cut;
    const before = this.stamps[cut - 1]?.time ?? 0;
    return old === undefined ? before : Math.max(before, old - 3);
  }
}

interface Slot { entry: number; word: number }
interface Press { slot: Slot; time: number; oldWord: number | null; oldLine: number }

/** Collects one time per word (or character), line after line, starting at one line. */
export class WordTimer {
  readonly entries: Entry[];
  readonly startTime: number;
  private readonly slots: Slot[] = [];
  private readonly presses: Press[] = [];

  constructor(entries: Entry[], from: number, unit: WordUnit) {
    this.entries = entries.map(cloneEntry);
    for (let e = from; e < this.entries.length; e++) {
      const entry = this.entries[e];
      if (!entry.text) continue;
      const fresh = splitWords(entry.text, unit);
      const same = entry.words && entry.words.map((w) => w.text).join('\u0000') === fresh.map((w) => w.text).join('\u0000');
      if (!same) entry.words = fresh;
      entry.words!.forEach((_, w) => this.slots.push({ entry: e, word: w }));
    }
    const first = this.slots[0];
    this.startTime = first ? Math.max(0, this.entries[first.entry].time - 2) : 0;
  }

  get pressed() { return this.presses.length; }
  get total() { return this.slots.length; }
  get finished() { return this.presses.length >= this.slots.length; }
  get nextSlot(): Slot | null { return this.slots[this.presses.length] ?? null; }
  /** The line being worked on: the next word's line, or the last line once finished. */
  get lineIndex(): number { return (this.nextSlot ?? this.slots[this.slots.length - 1])?.entry ?? -1; }

  tap(time: number) {
    const slot = this.nextSlot;
    if (!slot) return;
    const entry = this.entries[slot.entry];
    const word = entry.words![slot.word];
    const last = this.presses[this.presses.length - 1]?.time ?? -0.01;
    const t = Math.max(last + 0.01, time - REACTION_SECONDS, 0);
    this.presses.push({ slot, time: t, oldWord: word.time, oldLine: entry.time });
    word.time = t;
    // A karaoke line starts with its first word.
    if (slot.word === 0) entry.time = t;
  }

  private pop(): Press | undefined {
    const press = this.presses.pop();
    if (!press) return;
    const entry = this.entries[press.slot.entry];
    entry.words![press.slot.word].time = press.oldWord;
    entry.time = press.oldLine;
    return press;
  }

  undo(): number | null {
    const press = this.pop();
    if (!press) return null;
    const before = this.presses[this.presses.length - 1]?.time ?? this.startTime;
    return Math.max(before, press.time - 3);
  }

  rewindTo(time: number): boolean {
    const before = this.presses.length;
    while (this.presses.length && this.presses[this.presses.length - 1].time > time + 0.5) this.pop();
    return this.presses.length !== before;
  }

  /** Ends the session. Older times left on a half-done line no longer fit, so they are cleared. */
  stop(): Entry[] {
    const slot = this.nextSlot;
    if (slot && slot.word > 0) {
      const words = this.entries[slot.entry].words!;
      for (let w = slot.word; w < words.length; w++) words[w].time = null;
    }
    return this.entries.map(cloneEntry);
  }
}
