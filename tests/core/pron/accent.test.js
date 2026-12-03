import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  accentPattern,
  accentType,
  compareToAccent,
  lookupAccent,
  parseAccents,
} from '../../../src/core/pron/accent.js';

const index = parseAccents(readFileSync('public/data/accents-v1.tsv', 'utf8'));

describe('accent dictionary (Kanjium)', () => {
  it('finds words by reading, the card text deciding between homophones', () => {
    expect(lookupAccent(index, '道', 'みち')).toEqual([0]);
    expect(lookupAccent(index, '雨', 'あめ')).toEqual([1]);
    expect(lookupAccent(index, '飴', 'あめ')).toEqual([0]);
    expect(lookupAccent(index, '箸', 'はし')).toEqual([1]);
    expect(lookupAccent(index, '橋', 'はし')).toEqual([2]);
    expect(lookupAccent(index, 'ロビー', 'ろびー')).toEqual([1]);
    expect(lookupAccent(index, '先生', 'せんせい')).toEqual([3]);
    // card text with a note in brackets
    expect(lookupAccent(index, '打ち合わせ（打ち合わせる）', 'うちあわせ')).toEqual([0]);
    // homophones with different accents and no matching text: unknown
    expect(lookupAccent(index, '', 'あめ')).toBeNull();
    expect(lookupAccent(index, 'x', 'ぬぬぬぬぬ')).toBeNull();
  });

  it('turns an accent into high / low morae', () => {
    expect(accentPattern(0, 3)).toEqual(['L', 'H', 'H']);
    expect(accentPattern(1, 3)).toEqual(['H', 'L', 'L']);
    expect(accentPattern(2, 3)).toEqual(['L', 'H', 'L']);
    expect(accentPattern(3, 3)).toEqual(['L', 'H', 'H']);
    expect(accentType(0, 3)).toBe('heiban');
    expect(accentType(1, 3)).toBe('atamadaka');
    expect(accentType(2, 3)).toBe('nakadaka');
    expect(accentType(3, 3)).toBe('odaka');
  });

  it('compares the learner with the best fitting accent', () => {
    // 雨 (1): high-low; said low-high
    const good = compareToAccent([1, -2], [1], 'あめ');
    expect(good.ok).toBe(true);
    const wrong = compareToAccent([-1, 1], [1], 'あめ');
    expect(wrong).toMatchObject({ ok: false, type: 'atamadaka' });
    expect(wrong.steps[0]).toMatchObject({ ref: 'down', user: 'up' });
    // two accents: either is fine
    expect(compareToAccent([-1, 1], [1, 0], 'あめ')).toMatchObject({ ok: true, accent: 0 });
    // devoiced mora skipped
    expect(compareToAccent([-1, NaN, 1], [0], 'あした').ok).toBe(true);
  });
});
