export interface Word {
  /** Includes the spaces after it, so a line's words joined give back the line. */
  text: string;
  time: number | null;
}

/** One timed row. An empty text is a gap (간주): it ends the line before it. */
export interface Entry {
  time: number;
  text: string;
  words?: Word[];
  /** Second line under the lyric, such as a translation, for two-line subtitles. */
  sub?: string;
}

export type WordUnit = 'word' | 'char';

const CJK = '\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const BY_WORD = /\S+\s*/gu;
const BY_CHAR = new RegExp(`(?:[${CJK}]|[^\\s${CJK}]+)\\s*`, 'gu');
const PUNCTUATION_ONLY = /^[\p{P}\p{S}\s]+$/u;

/** Splits a line for karaoke timing: by spaces, or by each Korean/Japanese/Chinese character. */
export function splitWords(text: string, unit: WordUnit): Word[] {
  const tokens = text.trim().match(unit === 'word' ? BY_WORD : BY_CHAR) ?? [];
  const merged: string[] = [];
  let carry = '';
  for (const token of tokens) {
    if (PUNCTUATION_ONLY.test(token)) {
      // A comma sticks to the word before it, an opening bracket to the word after it.
      if (merged.length && !/\s$/.test(merged[merged.length - 1])) merged[merged.length - 1] += token;
      else carry += token;
      continue;
    }
    merged.push(carry + token);
    carry = '';
  }
  if (carry) {
    if (merged.length) merged[merged.length - 1] += carry;
    else merged.push(carry);
  }
  return merged.map((t) => ({ text: t, time: null }));
}

export function cloneEntry(entry: Entry): Entry {
  return entry.words ? { ...entry, words: entry.words.map((w) => ({ ...w })) } : { ...entry };
}

export function hasWordTimes(entry: Entry): boolean {
  return !!entry.text && !!entry.words?.length && entry.words.every((w) => w.time !== null);
}

/** Entries in time order; ties keep their written order. */
export function sortedEntries(entries: Entry[]): Entry[] {
  return entries.map((e, i) => [e, i] as const).sort((a, b) => a[0].time - b[0].time || a[1] - b[1]).map(([e]) => e);
}

export const LAST_LINE_SECONDS = 5;

/** When a line stops showing: the next row's time, or a few seconds after the last one. */
export function lineEnd(entries: Entry[], index: number, duration = 0): number {
  const start = entries[index].time;
  const next = entries[index + 1]?.time;
  if (next !== undefined && next > start) return next;
  const fallback = start + LAST_LINE_SECONDS;
  return duration > start ? Math.min(duration, fallback) : fallback;
}

/** The row showing at `time`, or -1 before the first one. Expects time order. */
export function activeIndex(entries: Entry[], time: number): number {
  let found = -1;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].time <= time) found = i;
    else break;
  }
  return found;
}

/** Moves a line and its word times together. */
export function shiftEntry(entry: Entry, delta: number) {
  entry.time = Math.max(0, entry.time + delta);
  for (const word of entry.words ?? []) if (word.time !== null) word.time = Math.max(0, word.time + delta);
}
