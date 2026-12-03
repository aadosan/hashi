import { describe, expect, it } from 'vitest';
import {
  clozeNumbers,
  revealClozeText,
  revealClozeTextOnly,
  extractClozeForTyping,
} from '../../../src/core/template/cloze.js';
import { stripHtml } from '../../../src/core/text/html.js';

describe('cloze numbers (cloze.rs cloze)', () => {
  it('collects numbers and ignores c0', () => {
    expect(clozeNumbers('test')).toEqual(new Set());
    expect(clozeNumbers('{{c2::te}}{{c1::s}}t{{')).toEqual(new Set([1, 2]));
    expect(clozeNumbers('{{c0::te}}s{{c2::t}}s')).toEqual(new Set([2]));
  });

  it('handles multi-ordinal clozes', () => {
    expect(clozeNumbers('{{c1,3::x}}')).toEqual(new Set([1, 3]));
  });
});

describe('revealClozeText', () => {
  it('shows hints on the question side', () => {
    expect(stripHtml(revealClozeText('{{c1::foo::bar}}', 1, true))).toBe('[bar]');
    expect(stripHtml(revealClozeText('{{c1::foo}}', 1, false))).toBe('foo');
  });

  it('handles nested clozes (cloze.rs nested_cloze_plain_text)', () => {
    const text = 'foo {{c1::bar {{c2::baz}}}}';
    expect(stripHtml(revealClozeText(text, 1, true))).toBe('foo [...]');
    expect(stripHtml(revealClozeText(text, 1, false))).toBe('foo bar baz');
    expect(stripHtml(revealClozeText(text, 2, true))).toBe('foo bar [...]');
    expect(stripHtml(revealClozeText(text, 2, false))).toBe('foo bar baz');
  });

  it('stores the hidden content of a nested active cloze in data-cloze', () => {
    expect(revealClozeText('{{c1::a {{c2::b}}}}', 1, true)).toBe(
      '<span class="cloze" data-cloze="a &lt;span class=&quot;cloze-inactive&quot; data-ordinal=&quot;2&quot;&gt;b&lt;/span&gt;" data-ordinal="1">[...]</span>',
    );
  });

  it('applies a multi-ordinal cloze to each card', () => {
    expect(stripHtml(revealClozeText('{{c1,2::x}} {{c3::y}}', 2, true))).toBe('[...] y');
  });

  it('keeps stray closing markers as text', () => {
    expect(revealClozeText('a}} {{c1::b}}', 1, false)).toBe(
      'a}} <span class="cloze" data-ordinal="1">b</span>',
    );
  });
});

describe('cloze-only (cloze.rs cloze_only)', () => {
  it('matches Anki', () => {
    expect(revealClozeTextOnly('foo', 1, true)).toBe('');
    expect(revealClozeTextOnly('foo {{c1::bar}}', 1, true)).toBe('...');
    expect(revealClozeTextOnly('foo {{c1::bar::baz}}', 1, true)).toBe('baz');
    expect(revealClozeTextOnly('foo {{c1::bar}}', 1, false)).toBe('bar');
    expect(revealClozeTextOnly('foo {{c1::bar}}', 2, false)).toBe('');
    expect(revealClozeTextOnly('{{c1::foo}} {{c1::bar}}', 1, false)).toBe('foo, bar');
  });
});

describe('extractClozeForTyping', () => {
  it('collapses identical answers', () => {
    expect(extractClozeForTyping('{{c1::a}} {{c1::a}}', 1)).toBe('a');
    expect(extractClozeForTyping('{{c1::a}} {{c1::b}}', 1)).toBe('a, b');
    expect(extractClozeForTyping('{{c1::a}}', 2)).toBe('');
  });
});
