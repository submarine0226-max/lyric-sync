import { describe, expect, it } from 'vitest';
import { splitLyrics } from '../src/lyrics/split';

// Example lyrics are written for these tests.
describe('splitLyrics', () => {
  it('separates original, reading and translation, with or without blank lines', () => {
    const expected = { original: ['朝が来る', '鳥が鳴く'], pronunciation: ['아사가 쿠루', '토리가 나쿠'], translation: ['아침이 온다', '새가 운다'] };
    expect(splitLyrics('朝が来る\n아사가 쿠루\n아침이 온다\n\n\n鳥が鳴く\r\n토리가 나쿠\r\n새가 운다')).toEqual(expected);
    expect(splitLyrics('朝が来る\n아사가 쿠루\n아침이 온다\n鳥が鳴く\n토리가 나쿠\n새가 운다')).toEqual(expected);
  });

  it('keeps plain lyrics as they are', () => {
    expect(splitLyrics('아침이 온다\n새가 운다\n\n또 하루')).toEqual({ original: ['아침이 온다', '새가 운다', '또 하루'] });
    expect(splitLyrics('朝が来る\n鳥が鳴く')).toEqual({ original: ['朝が来る', '鳥が鳴く'] });
    expect(splitLyrics(' \n\n ')).toEqual({ original: [] });
  });

  it('keeps a line that has no translation in every version', () => {
    const lists = splitLyrics('La la la\n\n朝が来る\n아사가 쿠루\n아침이 온다');
    expect(lists.translation).toEqual(['La la la', '아침이 온다']);
    expect(lists.pronunciation).toEqual(['La la la', '아사가 쿠루']);
  });
});
