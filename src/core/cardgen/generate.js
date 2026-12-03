/**
 * Card generation. Follows rslib/src/notetype/cardgen.rs:
 * - normal note types: template N produces a card if its front renders non-empty
 *   (special fields count as non-empty except FrontSide, and Tags only if tags exist);
 * - cloze note types: one card per cloze number (ord = number - 1, max 499).
 */
import { parseTemplate, rendersWithFields } from '../template/parse.js';
import { clozeNumbersInFields } from '../template/cloze.js';
import { fieldIsEmpty } from '../text/html.js';

/** @typedef {import('../model/types.js').NoteType} NoteType */

const SPECIAL_FIELDS = ['Card', 'CardFlag', 'Deck', 'Subdeck', 'Tags', 'Type', 'CardID'];

/**
 * Card ordinals the note should have.
 * @param {NoteType} nt
 * @param {string[]} fields
 * @param {string[]} tags
 * @returns {number[]}
 */
export function requiredOrds(nt, fields, tags) {
  if (nt.kind === 'cloze') {
    return [...clozeNumbersInFields(fields)].map((n) => Math.min(n - 1, 499)).sort((a, b) => a - b);
  }
  const names = new Set(nt.fields.map((f) => f.name));
  const nonEmpty = new Set(
    nt.fields.filter((_, i) => !fieldIsEmpty(fields[i] ?? '')).map((f) => f.name),
  );
  for (const s of SPECIAL_FIELDS) {
    if (!names.has(s) && (s !== 'Tags' || tags.length > 0)) nonEmpty.add(s);
  }
  /** @type {number[]} */
  const ords = [];
  nt.templates.forEach((t, ord) => {
    try {
      if (rendersWithFields(parseTemplate(t.qfmt), nonEmpty)) ords.push(ord);
    } catch {
      // template failed to parse; no card (Anki behaves the same)
    }
  });
  return ords;
}

/**
 * Compare required ords with existing cards after a note edit.
 * Anki never deletes cards automatically; it adds missing ones and reports
 * cards that became empty.
 * @param {NoteType} nt
 * @param {string[]} fields
 * @param {string[]} tags
 * @param {number[]} existingOrds
 */
export function diffCards(nt, fields, tags, existingOrds) {
  const required = new Set(requiredOrds(nt, fields, tags));
  const existing = new Set(existingOrds);
  return {
    toAdd: [...required].filter((o) => !existing.has(o)),
    nowEmpty: [...existing].filter((o) => !required.has(o)).sort((a, b) => a - b),
  };
}
