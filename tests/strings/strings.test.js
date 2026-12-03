import { describe, expect, it } from 'vitest';
import { strings as en } from '../../src/strings/en.js';
import { strings as pl } from '../../src/strings/pl.js';
import { strings as ja } from '../../src/strings/ja.js';

/**
 * Key paths of a strings table, with the kind of each leaf (text, function, list).
 * @param {any} obj
 * @param {string} [prefix]
 * @returns {string[]}
 */
function shape(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix + k;
    if (typeof v === 'function') return [`${path}()`];
    if (Array.isArray(v)) return [`${path}[${v.length}]`];
    if (v && typeof v === 'object') return shape(v, `${path}.`);
    return [path];
  });
}

describe('UI strings', () => {
  it.each([
    ['pl', pl],
    ['ja', ja],
  ])('%s has the same keys as en', (_, table) => {
    expect(shape(table)).toEqual(shape(en));
  });

  it('uses Polish plural forms', () => {
    expect(pl.editor.added(1)).toBe('Dodano (1 karta)');
    expect(pl.editor.added(3)).toBe('Dodano (3 karty)');
    expect(pl.editor.added(5)).toBe('Dodano (5 kart)');
    expect(pl.editor.added(12)).toBe('Dodano (12 kart)');
    expect(pl.editor.added(22)).toBe('Dodano (22 karty)');
  });
});
