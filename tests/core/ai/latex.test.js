import { describe, expect, it } from 'vitest';
import { plainSymbols } from '../../../src/core/ai/latex.js';
import { parseAddReply } from '../../../src/core/ai/add-card.js';

describe('plainSymbols', () => {
  it('turns LaTeX arrows and signs into Unicode', () => {
    expect(plainSymbols('ichinensei $\\rightarrow$ 一年生')).toBe('ichinensei → 一年生');
    expect(plainSymbols('a $ \\to $ b, c \\(\\Rightarrow\\) d, 2 \\times 3')).toBe(
      'a → b, c ⇒ d, 2 × 3',
    );
    expect(plainSymbols('\\rightarrowx stays, \\unknown stays')).toBe(
      '\\rightarrowx stays, \\unknown stays',
    );
    expect(plainSymbols('no math here')).toBe('no math here');
  });

  it('cleans "Add with AI" fields and messages', () => {
    const reply = parseAddReply(
      JSON.stringify({
        items: [
          {
            deck: 'D',
            cardType: 'ja-phrase',
            fields: { Japanese: '一年生', English: 'first-year $\\rightarrow$ freshman' },
          },
        ],
        message: 'Changed $\\rightarrow$ kanji',
      }),
      [{ name: 'D', cardTypes: ['ja-phrase'] }],
    );
    expect(reply?.message).toBe('Changed → kanji');
    expect(reply?.items[0]?.fields.English).toBe('first-year → freshman');
  });
});
