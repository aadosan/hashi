/**
 * What the AI assistant is told about a card (SPEC §11): deck name, card kind,
 * field names and plain-text field values (HTML and media stripped), answer
 * language and the language being studied (the card's deck, core/lang/languages.js).
 */
import { stripHtml } from '../text/html.js';

/** @typedef {import('../lang/languages.js').StudyLanguage} StudyLanguage */

/** @typedef {'PL' | 'EN' | 'JA'} AiLanguage */
/** @typedef {'explain' | 'examples' | 'kanji' | 'grammar' | 'improve' | 'ask'} AiAction */

/**
 * @typedef {object} AiContext
 * @property {string} deck
 * @property {string} kind      card kind label (Basic, Cloze, ...)
 * @property {{name: string, value: string}[]} fields  plain text
 * @property {AiLanguage} language   answers are written in it
 * @property {StudyLanguage} [study] the language being studied; absent: Japanese
 * @property {true} [katakana]   give the studied language's pronunciation in katakana
 *                               (Settings.aiKatakana; only for a language other than Japanese)
 * @property {TypeAnswer} [typeAnswer]  the card asks the learner to type the answer
 */

/**
 * @typedef {object} TypeAnswer
 * @property {string} field     name of the field the card checks
 * @property {string} expected  the expected answer, plain text
 * @property {string} typed     what the learner typed before the answer was shown ('' = nothing)
 */

export const AI_LANGUAGES = /** @type {AiLanguage[]} */ (['PL', 'EN', 'JA']);
export const AI_ACTIONS = /** @type {AiAction[]} */ ([
  'explain',
  'examples',
  'kanji',
  'grammar',
  'improve',
  'ask',
]);

/** Longest plain-text value sent per field; long notes are cut, not rejected. */
export const MAX_FIELD_CHARS = 2000;

// [sound:x.mp3] media references carry no meaning for the model
const AV_TAG_RE = /\[sound:[^\]]*\]/g;

/**
 * Plain text of a field: no HTML, no images or audio, collapsed whitespace.
 * @param {string} html
 */
export function fieldText(html) {
  const withBreaks = html.replace(/<br\s*\/?>|<\/(?:div|p|li)>/gi, '\n');
  return stripHtml(withBreaks.replace(AV_TAG_RE, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
    .slice(0, MAX_FIELD_CHARS);
}

// Han ideographs except the marks 々 〆 〇, which are Han too but not kanji to explain
const KANJI_RE = /(?![々〆〇])\p{Script=Han}/gu;

/**
 * Distinct kanji in the card fields, in order of first appearance.
 * @param {AiContext} ctx
 */
export function kanjiIn(ctx) {
  return [...new Set(ctx.fields.flatMap((f) => f.value.match(KANJI_RE) ?? []))];
}

/**
 * @param {{deck: string, kind: string, fieldNames: string[], fieldValues: string[], language: AiLanguage, study?: StudyLanguage, katakana?: boolean, typeAnswer?: {field: string, expected: string, typed: string} | null}} input
 * @returns {AiContext}
 */
export function buildContext({
  deck,
  kind,
  fieldNames,
  fieldValues,
  language,
  study,
  katakana,
  typeAnswer,
}) {
  const other = study && study !== 'ja';
  return {
    ...(other ? { study } : {}),
    ...(other && katakana ? { katakana: /** @type {const} */ (true) } : {}),
    deck,
    kind,
    fields: fieldNames
      .map((name, i) => ({ name, value: fieldText(fieldValues[i] ?? '') }))
      .filter((f) => f.value !== ''),
    language,
    ...(typeAnswer
      ? {
          typeAnswer: {
            field: typeAnswer.field,
            expected: fieldText(typeAnswer.expected),
            typed: typeAnswer.typed.trim().slice(0, MAX_FIELD_CHARS),
          },
        }
      : {}),
  };
}

/** Bumped when a preset prompt changes, so cached answers of the old prompt are not shown. */
const PROMPT_VERSIONS = { kanji: 2, examples: 2, grammar: 1 };

/**
 * The string hashed into the aiCache key: hash(noteId + action + language + field content).
 * @param {number} noteId
 * @param {AiAction} action
 * @param {AiContext} ctx
 */
export function cacheKeySource(noteId, action, ctx) {
  const version = PROMPT_VERSIONS[/** @type {'kanji' | 'examples' | 'grammar'} */ (action)];
  const key = [
    noteId,
    version ? `${action}@${version}` : action,
    ctx.language,
    ctx.fields.map((f) => [f.name, f.value]),
  ];
  // Japanese keeps the keys from before study languages
  if (ctx.study && ctx.study !== 'ja') key.push(ctx.study);
  // @2: the whole sentence in katakana, not only the word
  if (ctx.katakana) key.push('katakana@2');
  // the learner's typed answer changes what an explanation should say
  if (ctx.typeAnswer) key.push(['typed', ctx.typeAnswer.field, ctx.typeAnswer.typed]);
  return JSON.stringify(key);
}
