export type LyricKind = 'translation' | 'pronunciation' | 'original';

export const LYRIC_KIND_LABELS: Record<LyricKind, string> = {
  original: '원문',
  pronunciation: '발음',
  translation: '번역',
};

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

/**
 * Lyrics sites often give each Japanese line followed by its reading and its translation.
 * Returns one list per version, or only `original` when the text is plain lyrics.
 * (Same rules as 소리결's 자막 만들기.)
 */
export function splitLyrics(text: string): Partial<Record<LyricKind, string[]>> {
  const groups: string[][] = [];
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    let group: string[] | null = null;
    for (const line of block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      if (JAPANESE.test(line) || !group || !JAPANESE.test(group[0])) groups.push((group = [line]));
      else group.push(line);
    }
  }
  const original = groups.map((g) => g[0]);
  if (!groups.some((g) => g.length > 1)) return { original };
  const lists: Partial<Record<LyricKind, string[]>> = { translation: groups.map((g) => g[g.length - 1]) };
  if (groups.some((g) => g.length > 2)) lists.pronunciation = groups.map((g) => (g.length > 2 ? g[1] : g[0]));
  return { ...lists, original };
}
