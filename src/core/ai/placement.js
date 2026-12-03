/**
 * Where an AI-added note goes and how it is tagged. Pure functions;
 * services/ai-add.js reads the collection.
 * - New notes go to the end of their deck: Sort grows in steps of 10 (Production
 *   right after its Recognition), so the notes keep the order they were added in.
 * - Each word is two notes, Recognition and Production; the Production card
 *   waits PRODUCTION_DELAY_DAYS after the Recognition card is first studied.
 * - Tags: <lang>::dir::, ::topic::, ::type::.
 */
import { stripHtml } from '../text/html.js';

/** Days a Production card waits after its Recognition card was first studied. */
export const PRODUCTION_DELAY_DAYS = 3;

/**
 * Tags of a new note.
 * @param {string} prefix        the study language, e.g. "ja"
 * @param {string} topic         a few English words, or ""
 * @param {'vocab' | 'phrase' | 'grammar'} kind
 * @param {'recognition' | 'production' | null} dir
 */
export function tagsFor(prefix, topic, kind, dir) {
  const t = slug(topic);
  return [
    dir && `${prefix}::dir::${dir}`,
    t && `${prefix}::topic::${t}`,
    `${prefix}::type::${kind}`,
  ].filter(/** @returns {x is string} */ (x) => Boolean(x));
}

/** @param {string} s */
const slug = (s) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');

/**
 * Overview line of a note for the model: word | meaning | Topic.
 * @param {Record<string, string>} f
 * @param {[string, string]} [keys]  the word and meaning fields (Japanese, English; others Word, Meaning)
 */
export function overviewLine(f, keys = ['Japanese', 'English']) {
  const v = (/** @type {string} */ k) =>
    stripHtml(f[k] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  return [v(keys[0]), v(keys[1]), v('Topic')].join(' | ');
}
