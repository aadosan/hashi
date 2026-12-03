import { describe, expect, it } from 'vitest';
import { requiredOrds, diffCards } from '../../src/core/cardgen/generate.js';
import { stockNoteType } from '../../src/core/model/builtin-notetypes.js';
import { createIdGenerator, newGuid } from '../../src/core/model/ids.js';
import { renderCard } from '../../src/core/template/render.js';

const basic = stockNoteType(1, 1, 0);
const reversed = stockNoteType(2, 2, 0);
const typing = stockNoteType(4, 4, 0);
const cloze = stockNoteType(5, 5, 0);

describe('requiredOrds', () => {
  it('generates the Basic card only when Front is non-empty', () => {
    expect(requiredOrds(basic, ['front', ''], [])).toEqual([0]);
    expect(requiredOrds(basic, ['', 'back'], [])).toEqual([]);
    expect(requiredOrds(basic, ['<br>', 'back'], [])).toEqual([]);
  });

  it('generates both reversed cards when both sides are filled', () => {
    expect(requiredOrds(reversed, ['a', 'b'], [])).toEqual([0, 1]);
    expect(requiredOrds(reversed, ['a', ''], [])).toEqual([0]);
    expect(requiredOrds(reversed, ['', 'b'], [])).toEqual([1]);
  });

  it('generates one cloze card per number', () => {
    expect(requiredOrds(cloze, ['{{c1::a}} {{c3::b}} {{c1::c}}', ''], [])).toEqual([0, 2]);
    expect(requiredOrds(cloze, ['no clozes', ''], [])).toEqual([]);
  });

  it('treats special fields as non-empty, and Tags only with tags', () => {
    const nt = { ...basic, templates: [{ name: 'T', qfmt: '{{Tags}}', afmt: '' }] };
    expect(requiredOrds(nt, ['', ''], [])).toEqual([]);
    expect(requiredOrds(nt, ['', ''], ['x'])).toEqual([0]);
    const deck = { ...basic, templates: [{ name: 'T', qfmt: '{{Deck}}', afmt: '' }] };
    expect(requiredOrds(deck, ['', ''], [])).toEqual([0]);
  });

  it('skips templates that fail to parse', () => {
    const nt = { ...basic, templates: [{ name: 'T', qfmt: '{{#Front}}', afmt: '' }] };
    expect(requiredOrds(nt, ['x', ''], [])).toEqual([]);
  });
});

describe('diffCards', () => {
  it('adds new cloze cards and reports empty ones on edit', () => {
    expect(diffCards(cloze, ['{{c1::a}} {{c2::b}}', ''], [], [0, 2])).toEqual({
      toAdd: [1],
      nowEmpty: [2],
    });
  });
});

describe('stock note types render like Anki', () => {
  it('typing card has the type placeholder on both sides', () => {
    const out = renderCard({
      ...typing.templates[0],
      fields: { Front: 'Q', Back: 'A' },
      cardOrd: 0,
      isCloze: false,
    });
    expect(out.question).toBe('Q\n\n[[type:Back]]');
    expect(out.answer).toBe('Q\n\n<hr id=answer>\n\n[[type:Back]]');
  });

  it('cloze card shows Back Extra on the answer', () => {
    const out = renderCard({
      ...cloze.templates[0],
      fields: { Text: '{{c1::x}}', 'Back Extra': 'extra' },
      cardOrd: 0,
      isCloze: true,
    });
    expect(out.answer).toBe('<span class="cloze" data-ordinal="1">x</span><br>\nextra');
  });
});

describe('ids', () => {
  it('stays unique within the same millisecond', () => {
    const next = createIdGenerator();
    expect(next(1000)).toBe(1000);
    expect(next(1000)).toBe(1001);
    expect(next(999)).toBe(1002);
    expect(next(5000)).toBe(5000);
  });

  it('makes base91 guids', () => {
    const g = newGuid(() => 0.5);
    expect(g).toMatch(/^[\x21-\x7e]+$/);
    expect(newGuid(() => 0)).toBe('a');
  });
});
