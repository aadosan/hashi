import { describe, expect, it } from 'vitest';
import {
  CARD_TYPES,
  cardType,
  creatableNoteTypeDefs,
  generalNoteTypeDefs,
} from '../../../src/core/ai/card-types.js';

describe('card types', () => {
  it('card types are general for every language', () => {
    expect(new Set(CARD_TYPES.map((c) => c.family))).toEqual(new Set(['general']));
    expect(CARD_TYPES.map((c) => c.id)).toEqual([
      'ja-vocab',
      'ja-phrase',
      'ja-grammar',
      'pl-vocab',
      'pl-phrase',
      'pl-grammar',
      'en-vocab',
      'en-phrase',
      'en-grammar',
    ]);
  });

  it('japanese types keep the reading fields the pronunciation reads', () => {
    const vocab = /** @type {any} */ (cardType('ja-vocab'));
    expect(vocab).toMatchObject({
      lang: 'ja',
      main: 'Japanese',
      meaning: 'English',
      kind: 'vocab',
    });
    expect(vocab.fields).toEqual(['Japanese', 'Reading', 'Romaji', 'English', 'Topic', 'Notes']);
    expect(vocab.primary.test('Japanese Vocab — Recognition (JP→EN)')).toBe(true);
    expect(vocab.production.test('Japanese Vocab — Production (EN→JP)')).toBe(true);
  });

  it('every note type a card type names can be created, with its own look', () => {
    const defs = creatableNoteTypeDefs();
    for (const c of CARD_TYPES) {
      expect(defs.some((d) => c.primary.test(d.name))).toBe(true);
      if (c.production) expect(defs.some((d) => c.production?.test(d.name))).toBe(true);
    }
    for (const d of generalNoteTypeDefs('ja')) {
      expect(d.css).toContain('.jp');
      expect(d.fields).toContain('Sort');
    }
    expect(defs.map((d) => d.name).join(' ')).not.toMatch(/Life|Marugoto|Zdanie/);
  });
});
