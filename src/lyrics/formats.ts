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

export interface ExportOptions {
  /** Karaoke word times, where every word of a line is timed (.lrc, .vtt, .ass). */
  words?: boolean;
  /** The second line of two-line subtitles. */
  subs?: boolean;
  title?: string;
  artist?: string;
  /** Song length, so the last line does not outlast it. */
  duration?: number;
}

/** .lrc has no second line, so a sub line repeats the time stamp, which most players show together. */
export function toLrc(entries: Entry[], options: ExportOptions = {}): string {
  const head: string[] = [];
  if (options.title?.trim()) head.push(`[ti:${options.title.trim()}]`);
  if (options.artist?.trim()) head.push(`[ar:${options.artist.trim()}]`);
  const body = sortedEntries(entries).flatMap((entry) => {
    const stamp = `[${formatTime(entry.time)}]`;
    const line = options.words && hasWordTimes(entry)
      ? stamp + entry.words!.map((w) => `<${formatTime(w.time!)}>${w.text}`).join('').trimEnd()
      : stamp + entry.text;
    return options.subs && entry.text && entry.sub ? [line, stamp + entry.sub] : [line];
  });
  return [...head, ...body].map((line) => `${line}\n`).join('');
}

/** Lines with their show and hide times; gaps only end the line before them. */
function cues(entries: Entry[], duration = 0) {
  const sorted = sortedEntries(entries);
  return sorted.flatMap((entry, i) => (entry.text ? [{ entry, start: entry.time, end: lineEnd(sorted, i, duration) }] : []));
}

export function toSrt(entries: Entry[], options: ExportOptions = {}): string {
  return cues(entries, options.duration).map(({ entry, start, end }, i) => {
    const text = options.subs && entry.sub ? `${entry.text}\n${entry.sub}` : entry.text;
    return `${i + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`;
  }).join('\n');
}

const vttTime = (seconds: number) => formatSrtTime(seconds).replace(',', '.');
const vttEscape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** WebVTT for web video. Word times become inline time tags, which players use for karaoke. */
export function toVtt(entries: Entry[], options: ExportOptions = {}): string {
  const blocks = cues(entries, options.duration).map(({ entry, start, end }) => {
    let text = vttEscape(entry.text);
    if (options.words && hasWordTimes(entry)) {
      text = entry.words!.map((w, i) => (i === 0 || w.time! <= start ? '' : `<${vttTime(w.time!)}>`) + vttEscape(w.text)).join('').trimEnd();
    }
    if (options.subs && entry.sub) text += `\n${vttEscape(entry.sub)}`;
    return `${vttTime(start)} --> ${vttTime(end)}\n${text}\n`;
  });
  return ['WEBVTT\n', ...blocks].join('\n');
}

const cs = (seconds: number) => Math.max(0, Math.round(seconds * 100));
function assTime(seconds: number): string {
  const t = cs(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(t / 360000)}:${pad(Math.floor(t / 6000) % 60)}:${pad(Math.floor(t / 100) % 60)}.${pad(t % 100)}`;
}
/** Braces and backslashes start override codes in .ass, so they are swapped for look-alikes. */
const assEscape = (text: string) => text.replace(/\\/g, '＼').replace(/\{/g, '｛').replace(/\}/g, '｝');

const ASS_HEAD = (title: string) => `[Script Info]
; Made with Tapline
Title: ${title}
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Pretendard,72,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,0,2,80,80,130,1
Style: Karaoke,Pretendard,72,&H0058D1FF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,0,2,80,80,130,1
Style: Sub,Pretendard,46,&H00E6E6E6,&H00E6E6E6,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,0,2,80,80,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

/**
 * Advanced SubStation (.ass): styled subtitles for video editors and players.
 * Word times become \\kf fills (white to yellow as each word is sung); a sub line is its own event below.
 */
export function toAss(entries: Entry[], options: ExportOptions = {}): string {
  const events = cues(entries, options.duration).flatMap(({ entry, start, end }) => {
    const span = `${assTime(start)},${assTime(end)}`;
    let style = 'Default';
    let text = assEscape(entry.text);
    if (options.words && hasWordTimes(entry)) {
      style = 'Karaoke';
      const words = entry.words!;
      const lead = cs(words[0].time!) - cs(start);
      text = (lead > 0 ? `{\\k${lead}}` : '') + words.map((w, i) => {
        const next = i + 1 < words.length ? words[i + 1].time! : end;
        return `{\\kf${Math.max(1, cs(next) - cs(w.time!))}}${assEscape(w.text)}`;
      }).join('');
    }
    const lines = [`Dialogue: 0,${span},${style},,0,0,0,,${text}`];
    if (options.subs && entry.sub) lines.push(`Dialogue: 0,${span},Sub,,0,0,0,,${assEscape(entry.sub)}`);
    return lines;
  });
  return ASS_HEAD(options.title?.trim() || 'Tapline') + events.map((line) => `${line}\n`).join('');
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

/**
 * Drops gaps that end nothing (at the start, or right after another gap), and joins a line
 * that repeats the time of the line before it as that line's second line (.lrc translations).
 */
function tidy(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (const entry of sortedEntries(entries)) {
    const last = out[out.length - 1];
    if (!entry.text && (!last || !last.text)) continue;
    if (entry.text && last?.text && last.time === entry.time && last.sub === undefined && !entry.words) {
      last.sub = entry.text;
      continue;
    }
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

function scriptOf(text: string): string {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  if (/\p{Script=Latin}/u.test(text)) return 'latin';
  return 'other';
}

const srtSeconds = (stamp: string) => stamp.replace(',', '.').split(':').map(Number).reduce((t, p) => t * 60 + p, 0);

/** Reads .srt or .vtt. A pause between two subtitles becomes a gap. */
export function parseSrt(text: string): ParsedSubtitles {
  const cues: { start: number; end: number; text: string; sub?: string }[] = [];
  let current: { start: number; end: number } | null = null;
  const lines: string[] = [];
  const clean = (t: string) => t.replace(/<[^>]+>|\{[^}]*\}/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
  const flush = () => {
    const kept = lines.map(clean).filter(Boolean);
    if (current && kept.length) {
      // A second line in another script is a translation or reading; otherwise it is one wrapped line.
      const [first, ...rest] = kept;
      const sub = rest.join(' ');
      cues.push(rest.length && scriptOf(first) !== scriptOf(sub) ? { ...current, text: first, sub } : { ...current, text: kept.join(' ') });
    }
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
    entries.push(cue.sub ? { time: cue.start, text: cue.text, sub: cue.sub } : { time: cue.start, text: cue.text });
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
