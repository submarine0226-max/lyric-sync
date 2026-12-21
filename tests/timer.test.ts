import { describe, expect, it } from 'vitest';
import { toLrc } from '../src/lyrics/formats';
import type { Entry } from '../src/lyrics/model';
import { LineTimer, REACTION_SECONDS, WordTimer } from '../src/lyrics/timer';

describe('LineTimer', () => {
  it('records lines and gaps, taking the reaction time off', () => {
    const timer = new LineTimer(['하나', '둘']);
    timer.tap(1.15);
    timer.gap(4.15);
    timer.gap(5);
    timer.tap(65.15);
    expect(timer.finished).toBe(true);
    expect(toLrc(timer.entries)).toBe('[00:01.00]하나\n[00:04.00]\n[01:05.00]둘\n');
  });

  it('rounds cleanly at a minute and never goes below zero', () => {
    const timer = new LineTimer(['하나', '둘']);
    timer.tap(0);
    timer.tap(59.999 + REACTION_SECONDS);
    expect(toLrc(timer.entries)).toBe('[00:00.00]하나\n[01:00.00]둘\n');
  });

  it('undoes one press and replays from just before it', () => {
    const timer = new LineTimer(['하나', '둘', '셋']);
    expect(timer.undo()).toBeNull();
    timer.tap(10);
    timer.tap(20);
    expect(timer.undo()).toBeCloseTo(20 - REACTION_SECONDS - 3);
    expect(timer.next).toBe('둘');
  });

  it('redoes lines after the song is taken back', () => {
    const timer = new LineTimer(['하나', '둘', '셋']);
    timer.tap(10);
    timer.tap(20);
    expect(timer.rewindTo(20.1)).toBe(false);
    expect(timer.next).toBe('셋');
    expect(timer.rewindTo(15)).toBe(true);
    expect(timer.next).toBe('둘');
  });

  it('continues earlier work and restarts from a chosen line', () => {
    const timer = new LineTimer(['하나', '둘', '셋'], [{ time: 1, text: '하나' }, { time: 3, text: '' }, { time: 8, text: '둘' }]);
    expect(timer.done).toBe(2);
    expect(timer.next).toBe('셋');
    expect(timer.restartFrom(1)).toBe(5);
    expect(timer.entries).toEqual([{ time: 1, text: '하나' }, { time: 3, text: '' }]);
    expect(timer.next).toBe('둘');
    expect(timer.restartFrom(0)).toBe(0);
    expect(timer.done).toBe(0);
  });
});

describe('WordTimer', () => {
  const lines = (): Entry[] => [{ time: 1, text: '하나 둘' }, { time: 3, text: '' }, { time: 5, text: '셋' }];

  it('times every word across lines and moves the line to its first word', () => {
    const timer = new WordTimer(lines(), 0, 'word');
    expect(timer.total).toBe(3);
    expect(timer.startTime).toBe(0);
    timer.tap(1.35);
    timer.tap(2.15);
    expect(timer.lineIndex).toBe(2);
    timer.tap(5.15);
    expect(timer.finished).toBe(true);
    const entries = timer.stop();
    expect(entries[0].time).toBeCloseTo(1.2);
    expect(entries[0].words!.map((w) => w.time)).toEqual([expect.closeTo(1.2), expect.closeTo(2)]);
    expect(entries[2].words![0].time).toBeCloseTo(5);
    expect(toLrc(entries, { words: true })).toBe('[00:01.20]<00:01.20>하나 <00:02.00>둘\n[00:03.00]\n[00:05.00]<00:05.00>셋\n');
  });

  it('undo puts back the earlier times', () => {
    const timer = new WordTimer(lines(), 2, 'word');
    expect(timer.startTime).toBe(3);
    timer.tap(6.15);
    expect(timer.undo()).toBe(3);
    expect(timer.entries[2]).toEqual({ time: 5, text: '셋', words: [{ text: '셋', time: null }] });
  });

  it('clears the rest of a half-done line when stopped', () => {
    const start = lines();
    start[0].words = [{ text: '하나 ', time: 0.5 }, { text: '둘', time: 0.9 }];
    const timer = new WordTimer(start, 0, 'word');
    timer.tap(2.15);
    const entries = timer.stop();
    expect(entries[0].words!.map((w) => w.time)).toEqual([expect.closeTo(2), null]);
  });
});
