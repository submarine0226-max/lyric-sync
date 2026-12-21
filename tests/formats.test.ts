import { describe, expect, it } from 'vitest';
import { formatSrtTime, formatTime, parseLrc, parseSrt, parseSubtitleFile, parseTime, toAss, toLrc, toSrt, toVtt } from '../src/lyrics/formats';
import type { Entry } from '../src/lyrics/model';

const song: Entry[] = [
  { time: 1.5, text: '새벽의 창을 열면' },
  { time: 4.25, text: '바람이 불어와', words: [{ text: '바람이 ', time: 4.25 }, { text: '불어와', time: 5 }] },
  { time: 8, text: '' },
  { time: 12, text: '다시 노래해' },
];

describe('times', () => {
  it('formats and reads times', () => {
    expect(formatTime(65.456)).toBe('01:05.46');
    expect(formatSrtTime(3725.0456)).toBe('01:02:05,046');
    expect(parseTime('01:05.46')).toBeCloseTo(65.46);
    expect(parseTime('1:5')).toBeNull();
    expect(parseTime('1:05')).toBe(65);
    expect(parseTime('0:01:02,5')).toBeCloseTo(62.5);
    expect(parseTime('62.5')).toBe(62.5);
    expect(parseTime('1:75')).toBeNull();
    expect(parseTime('abc')).toBeNull();
  });
});

describe('.lrc', () => {
  it('writes lines, gaps, tags and karaoke words', () => {
    expect(toLrc(song, { title: '새벽', artist: '나' })).toBe(
      '[ti:새벽]\n[ar:나]\n[00:01.50]새벽의 창을 열면\n[00:04.25]바람이 불어와\n[00:08.00]\n[00:12.00]다시 노래해\n',
    );
    expect(toLrc(song, { words: true }).split('\n')[1]).toBe('[00:04.25]<00:04.25>바람이 <00:05.00>불어와');
  });

  it('reads back what it writes', () => {
    const parsed = parseLrc(toLrc(song, { words: true, title: '새벽', artist: '나' }));
    expect(parsed.title).toBe('새벽');
    expect(parsed.artist).toBe('나');
    expect(parsed.entries).toEqual(song);
  });

  it('handles repeated stamps, offset, metadata and gaps that end nothing', () => {
    const parsed = parseLrc('[offset:500]\n[by:someone]\n[00:00.00]\n[00:10.50][00:01.50]후렴\n[00:05.00]\n[00:06.00]\n');
    expect(parsed.entries).toEqual([{ time: 1, text: '후렴' }, { time: 4.5, text: '' }, { time: 10, text: '후렴' }]);
  });

  it('reads karaoke tags with an end tag and text before the first tag', () => {
    const parsed = parseLrc('[00:02.00]oh <00:02.50>바람 <00:03.00>분다<00:04.00>');
    expect(parsed.entries[0]).toEqual({
      time: 2, text: 'oh 바람 분다',
      words: [{ text: 'oh ', time: 2 }, { text: '바람 ', time: 2.5 }, { text: '분다', time: 3 }],
    });
  });
});

describe('.srt', () => {
  it('writes cues that end at the next row, skipping gaps', () => {
    expect(toSrt(song, { duration: 13 })).toBe(
      '1\n00:00:01,500 --> 00:00:04,250\n새벽의 창을 열면\n\n' +
      '2\n00:00:04,250 --> 00:00:08,000\n바람이 불어와\n\n' +
      '3\n00:00:12,000 --> 00:00:13,000\n다시 노래해\n',
    );
  });

  it('reads cues, turning pauses into gaps and joining lines', () => {
    const srt = '1\r\n00:00:01,500 --> 00:00:04,250\r\n<i>새벽의</i> 창을\r\n열면\r\n\r\n2\r\n00:00:04,250 --> 00:00:08,000\r\n바람이\r\n\r\n3\r\n00:00:12,000 --> 00:00:17,000\r\n다시\r\n';
    expect(parseSrt(srt).entries).toEqual([
      { time: 1.5, text: '새벽의 창을 열면' },
      { time: 4.25, text: '바람이' },
      { time: 8, text: '' },
      { time: 12, text: '다시' },
      { time: 17, text: '' },
    ]);
  });

  it('round-trips through .srt and detects the format by content', () => {
    const plain = song.map(({ words: _words, ...e }) => e);
    expect(parseSubtitleFile(toSrt(plain, { duration: 20 })).entries).toEqual([...plain, { time: 17, text: '' }]);
    expect(parseSubtitleFile('WEBVTT\n\n00:01.000 --> 00:02.000\n하나\n').entries).toEqual([{ time: 1, text: '하나' }, { time: 2, text: '' }]);
  });
});

describe('two-line subtitles', () => {
  const two: Entry[] = [
    { time: 1, text: '夜明けの窓', sub: '새벽의 창' },
    { time: 3, text: '小さな声で', sub: '작은 목소리로' },
  ];

  it('puts the sub line under the lyric in .srt and reads it back', () => {
    const srt = toSrt(two, { subs: true, duration: 5 });
    expect(srt).toContain('夜明けの窓\n새벽의 창\n');
    expect(parseSrt(srt).entries.slice(0, 2)).toEqual(two);
  });

  it('leaves the sub line out unless asked', () => {
    expect(toSrt(two, { duration: 5 })).not.toContain('새벽의 창');
  });

  it('keeps a wrapped line in one script as one line', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\n새벽의 창을\n열면\n';
    expect(parseSrt(srt).entries[0]).toEqual({ time: 1, text: '새벽의 창을 열면' });
  });

  it('repeats the time stamp in .lrc and joins it when read', () => {
    const lrc = toLrc(two, { subs: true });
    expect(lrc).toBe('[00:01.00]夜明けの窓\n[00:01.00]새벽의 창\n[00:03.00]小さな声で\n[00:03.00]작은 목소리로\n');
    expect(parseLrc(lrc).entries).toEqual(two);
  });
});

describe('.vtt', () => {
  it('writes a header, dotted times, escapes and word tags', () => {
    const vtt = toVtt([{ time: 1, text: 'a<b', sub: '아래' }, ...song.slice(1)], { words: true, subs: true, duration: 13 });
    expect(vtt.startsWith('WEBVTT\n\n00:00:01.000 --> 00:00:04.250\na&lt;b\n아래\n')).toBe(true);
    expect(vtt).toContain('바람이 <00:00:05.000>불어와\n');
    expect(parseSubtitleFile(vtt).entries[0]).toEqual({ time: 1, text: 'a<b', sub: '아래' });
  });
});

describe('.ass', () => {
  it('writes styled events with karaoke fills and a sub line', () => {
    const ass = toAss([{ ...song[1], sub: '아래' }, song[2]], { words: true, subs: true });
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('Dialogue: 0,0:00:04.25,0:00:08.00,Karaoke,,0,0,0,,{\\kf75}바람이 {\\kf300}불어와\n');
    expect(ass).toContain('Dialogue: 0,0:00:04.25,0:00:08.00,Sub,,0,0,0,,아래\n');
  });

  it('swaps braces so text cannot start override codes', () => {
    expect(toAss([{ time: 0, text: '{x}\\n' }], { duration: 2 })).toContain(',Default,,0,0,0,,｛x｝＼n\n');
  });
});
