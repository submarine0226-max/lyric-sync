import { describe, expect, it } from 'vitest';
import { activeIndex, lineEnd, shiftEntry, splitWords, type Entry } from '../src/lyrics/model';

const texts = (line: string, unit: 'word' | 'char') => splitWords(line, unit).map((w) => w.text);

describe('splitWords', () => {
  it('splits by spaces and keeps the spaces with the word', () => {
    expect(texts('새벽의 창을  열면', 'word')).toEqual(['새벽의 ', '창을  ', '열면']);
    expect(texts('  hello world ', 'word')).toEqual(['hello ', 'world']);
  });

  it('splits Korean and Japanese per character but keeps Latin words whole', () => {
    expect(texts('너를 불러', 'char')).toEqual(['너', '를 ', '불', '러']);
    expect(texts('夜明けの窓', 'char')).toEqual(['夜', '明', 'け', 'の', '窓']);
    expect(texts('oh 바람', 'char')).toEqual(['oh ', '바', '람']);
  });

  it('attaches punctuation to a neighbouring word', () => {
    expect(texts('안녕, 바람아!', 'char')).toEqual(['안', '녕, ', '바', '람', '아!']);
    expect(texts('「夜」の窓', 'char')).toEqual(['「夜」', 'の', '窓']);
    expect(texts('— 다시 시작', 'word')).toEqual(['— 다시 ', '시작']);
  });

  it('always joins back to the trimmed line', () => {
    for (const line of ['a  b', '新しい 朝!', '(하나) 둘, 셋…', '...']) {
      for (const unit of ['word', 'char'] as const) expect(texts(line, unit).join('')).toBe(line.trim());
    }
  });
});

describe('timing helpers', () => {
  const entries: Entry[] = [{ time: 1, text: '하나' }, { time: 4, text: '' }, { time: 10, text: '둘' }];

  it('finds the row on screen', () => {
    expect(activeIndex(entries, 0.5)).toBe(-1);
    expect(activeIndex(entries, 1)).toBe(0);
    expect(activeIndex(entries, 5)).toBe(1);
    expect(activeIndex(entries, 99)).toBe(2);
  });

  it('ends a line at the next row, or a few seconds later within the song', () => {
    expect(lineEnd(entries, 0)).toBe(4);
    expect(lineEnd(entries, 2)).toBe(15);
    expect(lineEnd(entries, 2, 12)).toBe(12);
  });

  it('moves word times with the line and never below zero', () => {
    const entry: Entry = { time: 1, text: 'a b', words: [{ text: 'a ', time: 1 }, { text: 'b', time: null }] };
    shiftEntry(entry, -2);
    expect(entry).toEqual({ time: 0, text: 'a b', words: [{ text: 'a ', time: 0 }, { text: 'b', time: null }] });
  });
});
