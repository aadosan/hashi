import { describe, expect, it } from 'vitest';
import { parseTemplate, rendersWithFields } from '../../../src/core/template/parse.js';
import { renderCard } from '../../../src/core/template/render.js';
import {
  furigana,
  kana,
  kanji,
  typeFilter,
  applyFilters,
  ttsFilter,
} from '../../../src/core/template/filters.js';
import { stripHtml, fieldIsEmpty } from '../../../src/core/text/html.js';

/** Render the question side of a simple template. */
const q = (qfmt, fields, cardOrd = 0, isCloze = false) =>
  renderCard({ qfmt, afmt: '', fields, cardOrd, isCloze });

describe('fieldIsEmpty (template.rs field_empty)', () => {
  it('treats whitespace and empty br/div as empty', () => {
    expect(fieldIsEmpty('')).toBe(true);
    expect(fieldIsEmpty(' ')).toBe(true);
    expect(fieldIsEmpty('<br>')).toBe(true);
    expect(fieldIsEmpty('<div> <br> </div>\n')).toBe(true);
    expect(fieldIsEmpty('x')).toBe(false);
    expect(fieldIsEmpty('<p></p>')).toBe(false);
  });
});

describe('parseTemplate', () => {
  it('parses replacements with filters in application order', () => {
    expect(parseTemplate('{{one:two:B}}')).toEqual([
      { type: 'replacement', key: 'B', filters: ['two', 'one'] },
    ]);
  });

  it('trims extra opening braces and whitespace', () => {
    expect(parseTemplate('{{{ Field }}}')).toEqual([
      { type: 'replacement', key: 'Field', filters: [] },
      { type: 'text', text: '}' },
    ]);
  });

  it('parses nested conditionals', () => {
    const nodes = parseTemplate('{{^E}}1{{#F}}2{{/F}}{{/E}}');
    expect(nodes[0]).toMatchObject({ type: 'conditional', key: 'E', negated: true });
  });

  it('reports unbalanced conditionals', () => {
    expect(() => parseTemplate('{{#A}}x')).toThrow(/Missing \{\{\/A\}\}/);
    expect(() => parseTemplate('{{/A}}')).toThrow(/no matching opening/);
    expect(() => parseTemplate('{{#A}}{{/B}}')).toThrow(/expected \{\{\/A\}\}/);
  });

  it('supports the legacy alternate syntax', () => {
    expect(parseTemplate('{{=<% %>=}}<%Front%> → {{Back}}')).toEqual([
      { type: 'replacement', key: 'Front', filters: [] },
      { type: 'text', text: ' → {{Back}}' },
    ]);
  });

  it('keeps unterminated handlebars as text', () => {
    expect(parseTemplate('a {{b')).toEqual([{ type: 'text', text: 'a {{b' }]);
  });
});

describe('rendering (template.rs render_single)', () => {
  const fields = { F: 'f', B: 'b', E: ' ' };

  it('substitutes fields', () => {
    expect(q('{{B}}A{{F}}', fields).question).toBe('bAf');
  });

  it('hides conditionals on empty fields', () => {
    expect(q('{{#E}}A{{/E}}{{F}}', fields).question).toBe('f');
  });

  it('errors on unknown conditional fields', () => {
    const out = q('{{#E}}{{^M}}A{{/M}}{{/E}}{{F}}', fields);
    expect(out.error).toMatch(/no field called 'M'/);
  });

  it('renders nested conditionals', () => {
    expect(q('{{^E}}1{{#F}}2{{#B}}{{F}}{{/B}}{{/F}}{{/E}}', fields).question).toBe('12f');
  });

  it('passes comments through untouched', () => {
    expect(q('{{^E}}1<!--{{#F}}2{{/F}}-->{{/E}}{{F}}', fields).question).toBe(
      '1<!--{{#F}}2{{/F}}-->f',
    );
  });

  it('evaluates card-number conditionals (card 2)', () => {
    expect(q('{{^c2}}1{{#c1}}2{{/c1}}{{/c2}}{{F}}', fields, 0).question).toBe('12f');
    expect(q('{{#c2}}two{{/c2}}{{F}}', fields, 1).question).toBe('twof');
  });

  it('skips unknown filters and warns', () => {
    const out = q('{{one::text:B}}', { B: '<b>b</b>' });
    expect(out.question).toBe('b');
    expect(out.warnings).toEqual(['Unknown filter "one" on field "B"']);
  });

  it('errors on unknown fields', () => {
    expect(q('{{X}}', fields).error).toMatch(/no field called 'X'/);
    expect(q('{{foo:text:X}}', fields).error).toMatch(/'\{\{foo:text:X\}\}'/);
  });

  it('allows a blank field name when filters are given', () => {
    expect(q('{{filter:}}{{F}}', fields).question).toBe('f');
  });
});

describe('renderCard (template.rs render_card)', () => {
  it('flags a blank front side', () => {
    const out = renderCard({
      qfmt: 'test{{E}}',
      afmt: '',
      fields: { E: '', N: 'N' },
      cardOrd: 1,
      isCloze: false,
    });
    expect(out.isEmpty).toBe(true);
    expect(out.question).toContain('blank');
  });

  it('renders FrontSide as empty on the question and as the question on the answer', () => {
    const out = renderCard({
      qfmt: '{{FrontSide}}{{N}}',
      afmt: '{{FrontSide}}<hr id=answer>{{N}}',
      fields: { N: 'N' },
      cardOrd: 0,
      isCloze: false,
    });
    expect(out.question).toBe('N');
    expect(out.answer).toBe('N<hr id=answer>N');
  });

  it('renders the stock Basic card like Anki (notetype/render.rs can_render_fully)', () => {
    const out = renderCard({
      qfmt: '{{Front}}',
      afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}',
      fields: { Front: 'front', Back: 'back' },
      cardOrd: 0,
      isCloze: false,
    });
    expect(out.answer).toBe('front\n\n<hr id=answer>\n\nback');
  });

  it('flags a cloze card whose number is missing', () => {
    const out = renderCard({
      qfmt: '{{cloze:Text}}',
      afmt: '',
      fields: { Text: '{{c1::a}}' },
      cardOrd: 1,
      isCloze: true,
    });
    expect(out.isEmpty).toBe(true);
  });
});

describe('rendersWithFields (template.rs nonempty)', () => {
  it('needs one non-empty replacement', () => {
    const nodes = parseTemplate('{{#Front}}{{Front}}{{/Front}}{{^Back}}x{{/Back}}');
    expect(rendersWithFields(nodes, new Set(['Front']))).toBe(true);
    expect(rendersWithFields(nodes, new Set(['Back']))).toBe(false);
    expect(rendersWithFields(nodes, new Set())).toBe(false);
  });
});

describe('filters (template_filters.rs)', () => {
  it('furigana, kana, kanji', () => {
    const text = 'test first[second] third[fourth]';
    expect(kana(text)).toBe('testsecondfourth');
    expect(kanji(text)).toBe('testfirstthird');
    expect(furigana('first[second]')).toBe('<ruby><rb>first</rb><rt>second</rt></ruby>');
  });

  it('leaves sound tags alone in ruby filters', () => {
    expect(furigana('[sound:a.mp3]')).toBe('[sound:a.mp3]');
  });

  it('type placeholders with modifiers in canonical order', () => {
    expect(typeFilter('Front', [])).toBe('[[type:Front]]');
    expect(typeFilter('Front', ['ci', 'nc'])).toBe('[[type:nc:ci:Front]]');
    const ctx = { cardOrd: 0, question: true };
    expect(applyFilters('ignored', ['cloze', 'type'], 'Text', ctx).text).toBe(
      '[[type:cloze:Text]]',
    );
    expect(applyFilters('ignored', ['some', 'unknown', 'type'], 'Text', ctx).text).toBe(
      '[[type:Text]]',
    );
    expect(applyFilters('ignored', ['type-nc'], 'Text', ctx).text).toBe('[[type:nc:Text]]');
  });

  it('cloze filter with card ordinal and side', () => {
    const text = '{{c1::one}} {{c2::two::hint}}';
    const f = (cardOrd, question) =>
      applyFilters(text, ['cloze'], 'Text', { cardOrd, question }).text;
    expect(stripHtml(f(0, true))).toBe('[...] two');
    expect(f(0, true)).toBe(
      '<span class="cloze" data-cloze="one" data-ordinal="1">[...]</span> <span class="cloze-inactive" data-ordinal="2">two</span>',
    );
    expect(stripHtml(f(1, true))).toBe('one [hint]');
    expect(stripHtml(f(1, false))).toBe('one two');
    expect(f(2, true)).toBe('');
  });

  it('tts', () => {
    expect(ttsFilter('en_US voices=Bob,Jane', 'foo')).toBe(
      '[anki:tts lang=en_US voices=Bob,Jane]foo[/anki:tts]',
    );
    const out = q('{{tts ja_JP:cloze-only:Text}}', { Text: '{{c1::犬}}です' }, 0, true);
    expect(out.question).toBe('[anki:tts lang=ja_JP]...[/anki:tts]');
  });

  it('hint renders a reveal link without inline JS', () => {
    const out = q('{{hint:F}}', { F: 'secret' });
    expect(out.question).toContain('class="hint"');
    expect(out.question).toContain('secret');
    expect(out.question).not.toContain('onclick');
  });
});
