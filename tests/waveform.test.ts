import { describe, expect, it } from 'vitest';
import { computePeaks } from '../src/waveform';

describe('computePeaks', () => {
  it('keeps the min and max of each slice, mixing channels', () => {
    const left = new Float32Array([0, 1, -1, 0, 0.5, 0.5, 0, 0]);
    const right = new Float32Array([0, 1, 1, 0, 0.5, -0.5, 0, 0]);
    const peaks = computePeaks([left, right], 8, 2);
    expect(peaks.duration).toBe(1);
    expect([...peaks.max]).toEqual([1, 0.5]);
    expect([...peaks.min]).toEqual([0, 0]);
  });

  it('handles silence and empty input', () => {
    expect(computePeaks([new Float32Array(0)], 44100).min.length).toBe(0);
    expect([...computePeaks([new Float32Array(10)], 10, 5).max]).toEqual([0, 0, 0, 0, 0]);
  });
});
