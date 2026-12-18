import { describe, expect, it } from 'vitest';
import meta from '../public/data/meta.json';
import prompts from '../public/data/prompts.json';
describe('漢字データ', () => { it('公式の小学校配当字数を満たす', () => expect(['e1','e2','e3','e4','e5','e6'].map(k => meta[k as keyof typeof meta].length)).toEqual([80,160,200,202,193,191])); it('常用漢字2136字に重複がない', () => expect(new Set(meta.joyo).size).toBe(2136)); it('全常用漢字に正式な読みと用例がある', () => expect(meta.joyo.filter(char => !(prompts as Record<string, { reading: string; example: string }>)[char]?.example.includes(char))).toEqual([])); });

describe('テストの例文', () => {
  it('常用漢字すべてに空欄が1つの短い例文がある', () => {
    const data: Record<string, { reading: string; example: string }> = prompts;
    const invalid = meta.joyo.filter(char => {
      const prompt = data[char];
      if (!prompt?.reading.trim()) return true;
      const { example } = prompt;
      const length = [...example].length;
      return length < 4 || length > 12 || example.split(char).length !== 2 || /[□○]/.test(example);
    });
    expect(invalid).toEqual([]);
  });

  it('「食」は「たべる」の読みで「りんごを□べる」になる', () => {
    expect(prompts.食.reading).toBe('たべる');
    expect(prompts.食.example.replaceAll('食', '□')).toBe('りんごを□べる');
  });

  it.each([
    ['被', 'こうむる', '損害を□る'],
    ['獲', 'カク', '金メダルを□得する'],
    ['脅', 'おびやかす', '嵐が町を□かす'],
    ['温', 'あたたかい', 'スープが□かい'],
    ['柔', 'やわらかい', '布が□らかい'],
    ['暖', 'あたたかい', '部屋が□かい'],
    ['軟', 'やわらかい', '土が□らかい'],
  ] as const)('「%s」の読み「%s」が例文「%s」に合う', (char, reading, example) => {
    expect(prompts[char].reading).toBe(reading);
    expect(prompts[char].example.replaceAll(char, '□')).toBe(example);
  });
});
