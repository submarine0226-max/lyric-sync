import { describe, expect, it } from 'vitest';
import { parseYouTubeId } from '../src/player';

describe('parseYouTubeId', () => {
  it('reads the usual link shapes', () => {
    const id = 'abcDEF12_-x';
    for (const link of [
      `https://www.youtube.com/watch?v=${id}&t=30s`,
      `youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=xyz`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://music.youtube.com/watch?v=${id}&list=RD`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}`,
      id,
    ]) expect(parseYouTubeId(link)).toBe(id);
  });

  it('refuses other sites and broken ids', () => {
    expect(parseYouTubeId('https://example.com/watch?v=abcDEF12_-x')).toBeNull();
    expect(parseYouTubeId('https://youtu.be/short')).toBeNull();
    expect(parseYouTubeId('그냥 글자')).toBeNull();
  });
});
