/**
 * Built-in template filters.
 * Behavior follows rslib/src/template_filters.rs (apply_filters, furigana/kana/kanji,
 * type_filter, hint_filter, tts_filter).
 */
import { stripHtml, escapeAttr } from '../text/html.js';
import { revealClozeText, revealClozeTextOnly } from './cloze.js';

/**
 * @typedef {object} FilterContext
 * @property {number} cardOrd      0-based template/card ordinal
 * @property {boolean} question    true while rendering the question side
 */

/** Order in which modifiers are written into a [[type:...]] placeholder. */
const TYPE_MODIFIERS = ['cloze', 'nc', 'ci'];

// " ?([^ >]+?)\[(.+?)\]" from template_filters.rs
const FURIGANA_RE = / ?([^ >]+?)\[(.+?)\]/g;

/**
 * @param {string} text
 * @param {(base: string, reading: string) => string} fn
 */
function rubyReplace(text, fn) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(FURIGANA_RE, (whole, base, reading) =>
      reading.startsWith('sound:') ? whole : fn(base, reading),
    );
}

/** @param {string} text */
export const furigana = (text) =>
  rubyReplace(text, (b, r) => `<ruby><rb>${b}</rb><rt>${r}</rt></ruby>`);
/** @param {string} text */
export const kana = (text) => rubyReplace(text, (_b, r) => r);
/** @param {string} text */
export const kanji = (text) => rubyReplace(text, (b) => b);

/**
 * @param {string} fieldName
 * @param {string[]} modifiers
 */
export function typeFilter(fieldName, modifiers) {
  const prefix = TYPE_MODIFIERS.filter((m) => modifiers.includes(m))
    .map((m) => `${m}:`)
    .join('');
  return `[[type:${prefix}${fieldName}]]`;
}

/**
 * Stable short id for hint elements (Anki uses blake3; any stable hash works).
 * @param {string} s
 */
function hashId(s) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Click-to-reveal hint. Anki uses an inline onclick handler; we emit data
 * attributes and the card view wires up the click (inline JS is sanitized away).
 * @param {string} text
 * @param {string} fieldName
 */
export function hintFilter(text, fieldName) {
  if (text.trim() === '') return text;
  const id = hashId(text + fieldName);
  return `<a class="hint" href="#" data-hint="hint${id}" draggable="false">${escapeAttr(fieldName)}</a><div id="hint${id}" class="hint" style="display: none">${text}</div>`;
}

/**
 * @param {string} options  e.g. "en_US voices=Bob speed=1.2"
 * @param {string} text
 */
export function ttsFilter(options, text) {
  return `[anki:tts lang=${options}]${text}[/anki:tts]`;
}

/**
 * Apply one filter. Returns null when the filter is unknown.
 * @param {string} name
 * @param {string} text
 * @param {string} fieldName
 * @param {FilterContext} ctx
 * @returns {string | null}
 */
function applyFilter(name, text, fieldName, ctx) {
  switch (name) {
    case 'text':
      return stripHtml(text);
    case 'furigana':
      return furigana(text);
    case 'kanji':
      return kanji(text);
    case 'kana':
      return kana(text);
    case 'type':
      return typeFilter(fieldName, []);
    case 'type-cloze':
      return typeFilter(fieldName, ['cloze']);
    case 'type-nc':
      return typeFilter(fieldName, ['nc']);
    case 'hint':
      return hintFilter(text, fieldName);
    case 'cloze':
      return revealClozeText(text, ctx.cardOrd + 1, ctx.question);
    case 'cloze-only':
      return revealClozeTextOnly(text, ctx.cardOrd + 1, ctx.question);
    case '':
      // two colons in a row; ignored
      return text;
    default:
      if (name.startsWith('tts ')) return ttsFilter(name.slice(4), text);
      return null;
  }
}

/**
 * Apply filters in order. Unknown filters are skipped (the text passes through
 * unchanged) and reported in `unknown`.
 * @param {string} text
 * @param {string[]} filters  application order
 * @param {string} fieldName
 * @param {FilterContext} ctx
 * @returns {{text: string, unknown: string[]}}
 */
export function applyFilters(text, filters, fieldName, ctx) {
  // An outermost type: folds recognized modifiers into the placeholder; other filters are ignored.
  if (filters.length && filters[filters.length - 1] === 'type') {
    return { text: typeFilter(fieldName, filters.slice(0, -1)), unknown: [] };
  }
  /** @type {string[]} */
  const unknown = [];
  for (const name of filters) {
    const out = applyFilter(name, text, fieldName, ctx);
    if (out === null) unknown.push(name);
    else text = out;
  }
  return { text, unknown };
}
