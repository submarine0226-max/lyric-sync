import { hasWordTimes, lineEnd, sortedEntries, type Entry, type Word } from './model';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `mm:ss.cc`, the way times are shown and typed in this app and in .lrc files. */
export function formatTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  return `${pad(Math.floor(cs / 6000))}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}

/** `hh:mm:ss,mmm` for .srt. */
export function formatSrtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/** Reads a typed time: `1:02.5`, `01:02.50`, `0:01:02,500` or plain seconds `62.5`. */
export function parseTime(text: string): number | null {
  const value = text.trim().replace(',', '.');
  if (!/^\d+(?::\d{2}){0,2}(?:\.\d+)?$/.test(value)) return null;
  const parts = value.split(':').map(Number);
  if (parts.slice(1).some((p) => p >= 60)) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export interface LrcOptions {
  words?: boolean;
  title?: string;
  artist?: string;
}

export function toLrc(entries: Entry[], options: LrcOptions = {}): string {
  const head: string[] = [];
  if (options.title?.trim()) head.push(`[ti:${options.title.trim()}]`);
  if (options.artist?.trim()) head.push(`[ar:${options.artist.trim()}]`);
  const body = sortedEntries(entries).map((entry) => {
    const stamp = `[${formatTime(entry.time)}]`;
    if (!options.words || !hasWordTimes(entry)) return stamp + entry.text;
    return stamp + entry.words!.map((w) => `<${formatTime(w.time!)}>${w.text}`).join('').trimEnd();
  });
  return [...head, ...body].map((line) => `${line}\n`).join('');
}

export function toSrt(entries: Entry[], duration = 0): string {
  const sorted = sortedEntries(entries);
  const blocks: string[] = [];
  sorted.forEach((entry, i) => {
    if (!entry.text) return;
    const end = lineEnd(sorted, i, duration);
    blocks.push(`${blocks.length + 1}\n${formatSrtTime(entry.time)} --> ${formatSrtTime(end)}\n${entry.text}\n`);
  });
  return blocks.join('\n');
}

export interface ParsedSubtitles {
  entries: Entry[];
  title?: string;
  artist?: string;
}

const LRC_TIME = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const LRC_WORD_TIME = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/;
const LRC_META = /^\[([a-z]+):(.*)\]\s*$/i;
const SRT_TIMING = /((?:\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3})/;

const lrcSeconds = (minutes: string, seconds: string) => Number(minutes) * 60 + Number(seconds.replace(':', '.'));

/** Drops gaps that end nothing: at the start, or right after another gap. */
function tidy(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (const entry of sortedEntries(entries)) {
    if (!entry.text && (!out.length || !out[out.length - 1].text)) continue;
    out.push(entry);
  }
  return out;
}

/** Reads `<mm:ss.xx>word` karaoke tags. Text before the first tag starts with the line. */
function lrcWords(body: string, lineTime: number, offset: number): { text: string; words?: Word[] } {
  const parts = body.split(LRC_WORD_TIME);
  if (parts.length === 1) return { text: body.trim() };
  const words: Word[] = [];
  const push = (text: string, time: number) => {
    if (!text) return;
    if (!text.trim()) { if (words.length) words[words.length - 1].text += text; return; }
    words.push({ text, time });
  };
  push(parts[0].trimStart(), lineTime);
  for (let i = 1; i < parts.length; i += 3) {
    push(parts[i + 2] ?? '', Math.max(0, lrcSeconds(parts[i], parts[i + 1]) - offset));
  }
  if (words.length) {
    words[0].text = words[0].text.trimStart();
    words[words.length - 1].text = words[words.length - 1].text.trimEnd();
  }
  const text = words.map((w) => w.text).join('');
  return words.length ? { text, words } : { text };
}

export function parseLrc(text: string): ParsedSubtitles {
  const result: ParsedSubtitles = { entries: [] };
  const lines = text.split(/\r?\n/);
  let offset = 0;
  for (const line of lines) {
    const meta = LRC_META.exec(line.trim());
    if (meta && !/^\d/.test(meta[1])) {
      const key = meta[1].toLowerCase();
      if (key === 'offset') offset = (Number(meta[2]) || 0) / 1000;
    }
  }
  for (const raw of lines) {
    const line = raw.trim();
    const meta = LRC_META.exec(line);
    if (meta && !/^\d/.test(meta[1])) {
      const key = meta[1].toLowerCase();
      if (key === 'ti') result.title = meta[2].trim();
      if (key === 'ar') result.artist = meta[2].trim();
      continue;
    }
    const times = [...line.matchAll(LRC_TIME)].map((m) => Math.max(0, lrcSeconds(m[1], m[2]) - offset));
    if (!times.length) continue;
    const body = line.replace(LRC_TIME, '');
    times.forEach((time, i) => {
      const { text, words } = lrcWords(body, time, offset);
      result.entries.push(i === 0 && words ? { time, text, words } : { time, text });
    });
  }
  result.entries = tidy(result.entries);
  return result;
}

const srtSeconds = (stamp: string) => stamp.replace(',', '.').split(':').map(Number).reduce((t, p) => t * 60 + p, 0);

/** Reads .srt or .vtt. A pause between two subtitles becomes a gap. */
export function parseSrt(text: string): ParsedSubtitles {
  const cues: { start: number; end: number; text: string }[] = [];
  let current: { start: number; end: number } | null = null;
  const lines: string[] = [];
  const flush = () => {
    const joined = lines.join(' ').replace(/<[^>]+>|\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
    if (current && joined) cues.push({ ...current, text: joined });
    current = null;
    lines.length = 0;
  };
  for (const line of text.split(/\r?\n/)) {
    const timing = SRT_TIMING.exec(line);
    if (timing) {
      flush();
      current = { start: srtSeconds(timing[1]), end: srtSeconds(timing[2]) };
    } else if (!line.trim()) {
      flush();
    } else if (current) {
      lines.push(line.trim());
    }
  }
  flush();
  cues.sort((a, b) => a.start - b.start);
  const entries: Entry[] = [];
  cues.forEach((cue, i) => {
    entries.push({ time: cue.start, text: cue.text });
    const next = cues[i + 1];
    if (cue.end > cue.start && (!next || next.start - cue.end > 0.05)) entries.push({ time: cue.end, text: '' });
  });
  return { entries: tidy(entries) };
}

/** Reads .lrc, .srt or .vtt by content, so a wrong file extension does not matter. */
export function parseSubtitleFile(text: string): ParsedSubtitles {
  return SRT_TIMING.test(text) ? parseSrt(text) : parseLrc(text);
}

/** Korean subtitle files are often saved as EUC-KR rather than UTF-8. */
export function decodeText(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '가사';
}
