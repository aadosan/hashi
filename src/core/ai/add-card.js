/**
 * "Add with AI": the model turns words, phrases or grammar points the user heard
 * into notes: for each it picks one of the existing decks, one of the card types
 * allowed there (core/ai/card-types.js), the fields and the note it should be
 * placed after. Pure: the prompt and validation are shared by the client and the
 * Netlify Function (the function owns the prompt, the client sends the input and
 * an overview of the candidate decks).
 *
 * The overview lists each deck's notes as compact lines, so the model sees what
 * is already there (duplicates, topics). It never creates a
 * deck: every item must name one of the listed decks, and the user accepts each
 * suggestion before anything is saved.
 */
import { ALL_FIELDS, CARD_TYPES, CARD_TYPE_IDS, cardType } from './card-types.js';
import { plainSymbols, PLAIN_SYMBOLS_RULE } from './latex.js';
import { AI_LANGUAGES } from './context.js';
import { LANGUAGES } from '../lang/languages.js';

export const MAX_INPUT_CHARS = 2000;
/** Items one request may suggest. */
export const MAX_ITEMS = 10;
export const MAX_DECKS = 20;
/** About 150k tokens: room for a few thousand notes. */
export const MAX_OVERVIEW_CHARS = 600_000;

/**
 * @typedef {object} AddDeck
 * @property {string} name
 * @property {string} description   what belongs there and how its fields are used
 * @property {string[]} cardTypes   ids of the card types allowed in the deck
 * @property {string[]} lines       existing notes, one per line
 */

/**
 * @typedef {object} AddSuggestion
 * @property {string} deck                   one of the listed deck names
 * @property {string} cardType               one of the deck's card types
 * @property {Record<string, string>} fields the card type's fields
 * @property {string | null} afterSort       always null: new notes go to the end of their deck (kept in the schema for older clients)
 * @property {string} reason                 one or two sentences: why this deck, type and place
 * @property {string | null} duplicate       an existing note with the same meaning, if any
 * @property {number} [productionDays]        chosen in the preview: Production waits this many days
 */

/** Names of the languages meanings can be written in (Settings.aiLanguage). */
const MEANING_LANGUAGES = { PL: 'Polish', EN: 'English', JA: 'Japanese' };

const RULES_HEAD = (/** @type {string} */ learner) =>
  `You add flashcards to the spaced-repetition collection of a learner of ${learner}.
The user describes one or more things they heard or want to learn (words, phrases or grammar points), in any language and possibly informally, maybe misspelled.

Return one item per distinct thing to learn (at most ${MAX_ITEMS}; a pair like a greeting and its reply is two items). For each item choose exactly one deck from the list below (never invent one) and one of the card types that deck allows, then fill in the fields of that card type, following the conventions you see in the existing notes of the deck:
- Word card types create a Recognition and a Production card; use them for single words. Phrase types are for set expressions and sentences, Grammar for grammar points and constructions.`;

/** Field conventions per study language. @type {Record<string, (meaning: string, katakana: boolean) => string[]>} */
const FIELD_RULES = {
  ja: () => [
    '- Japanese: as learners write it, with kanji where the deck uses them. Verbs in the polite ます form followed by the dictionary form in full-width brackets, e.g. 食べます（食べる）. For grammar, the pattern, e.g. 〜てもいいですか.',
    '- Reading: hiragana reading when Japanese contains kanji, in the same shape (e.g. たべます（たべる）); empty when Japanese is kana only.',
    '- Romaji: Hepburn with long vowels doubled as in the deck (e.g. "tabemasu (taberu)", "otoosan").',
    "- English: a short English meaning, like the deck's English field.",
    '- Example, ExampleEnglish (grammar only): one short natural example sentence and its English translation.',
    '- Topic: one to three lowercase English words (e.g. food, work, travel). Notes: optional short usage note or where it was heard; keep empty if nothing useful.',
  ],
  pl: (meaning, katakana) => [
    '- Word (Polish cards): always with Polish diacritics. A noun in the nominative singular; a verb as its aspect pair "imperfective / perfective" (e.g. "robić / zrobić"), one form when it has no pair; an adjective in the masculine form. Phrases and sentences as they are said. For grammar, the construction, e.g. "chcieć + bezokolicznik".',
    '- Grammar (Polish words): a noun "m", "ż" or "n" ("m (mos)" for masculine personal nouns), with an irregular plural or genitive when it is surprising; a verb "ndk / dk" (or just "ndk" / "dk") and the case it takes when it is not the accusative, e.g. "ndk / dk, + Narzędnik"; an adjective its three forms, e.g. "duży / duża / duże".',
    ...GENERAL_RULES(meaning, 'Polish', katakana),
  ],
  en: (meaning, katakana) => [
    '- Word (English cards): the base form (verbs without "to", nouns in the singular); phrasal verbs and idioms whole. For grammar, the construction, e.g. "used to + infinitive".',
    '- Grammar (English words): the part of speech, the IPA in slashes and irregular forms, e.g. "verb, /ɡoʊ/, went, gone".',
    ...GENERAL_RULES(meaning, 'English', katakana),
  ],
};

/** @param {string} meaning @param {string} lang @param {boolean} katakana */
function GENERAL_RULES(meaning, lang, katakana) {
  return [
    katakana
      ? `- Pronunciation (${lang} cards): always fill it, unless the user asks you not to: Word (for phrases the whole phrase) in katakana, the way a Japanese speaker would read it aloud, words separated by ・ and the two forms of a pair by /, e.g. "dzień dobry" -> "ジェン・ドブリ".`
      : `- Pronunciation (${lang} cards): always fill it, unless the user asks you not to: the IPA of Word in slashes, e.g. /ˈd͡ʑɛɲ ˈdɔbrɨ/.`,
    `- Meaning (${lang} cards): a short meaning in ${meaning}, like a learner's dictionary gives it.`,
    `- Example, ExampleMeaning (${lang} cards): one short natural sentence in ${lang} that uses the word or construction, and its translation into ${meaning}. Optional for words, needed for grammar.`,
    `- Topic (${lang} cards): one to three lowercase English words (e.g. food, work, travel). Notes: optional short usage note or where it was heard; keep empty if nothing useful.`,
  ];
}

const RULES_TAIL = () =>
  [
    '- Fields the card type does not have: an empty string. Each field holds only its own value.',
    '- afterSort: always null (new notes go to the end of their deck).',
    '- duplicate: if a note with the same meaning already exists in ANY listed deck, write it as "<its word> (<deck name>)"; otherwise null.',
    '- reason: one or two sentences in English: why this deck, card type and place.',
    '',
    'Choose the deck of the language the item is in; when a language has subdecks for words, phrases and grammar, use the matching one.',
    '',
    'The conversation may continue: your earlier answers are given back to you as JSON with the items as they are now (the user may have edited fields, and items already saved or discarded are gone). The user then asks for changes ("use kanji in the second one", "add an example"), more items, or asks a question. Always return the complete current list of items with the requested changes applied (unchanged items as they are, in the same order; new items at the end; an empty list only when the user asks to remove everything).',
    '- message: a short reply to the user in the language they write in: what you changed, or the answer to their question (kept brief, plain text). Empty on the first answer unless something needs explaining.',
    `- ${PLAIN_SYMBOLS_RULE}`,
  ].join('\n');

/**
 * @param {string} input
 * @param {AddDeck[]} decks
 * @param {import('./context.js').AiLanguage} [meaning]  language of the Meaning fields
 * @param {boolean} [katakana]  Pronunciation in katakana (the learner reads Japanese), else IPA
 */
export function addCardPrompt(input, decks, meaning = 'EN', katakana = false) {
  const used = new Set(decks.flatMap((d) => d.cardTypes));
  const usedTypes = CARD_TYPES.filter((c) => used.has(c.id));
  const langs = [...new Set(usedTypes.map((c) => c.lang))];
  const types = usedTypes
    .map((c) => `- ${c.id}: ${c.label}. Fields: ${c.fields.join(', ')}`)
    .join('\n');
  const overview = decks
    .map((d) =>
      [
        `### Deck: ${d.name}`,
        d.description,
        `Card types: ${d.cardTypes.join(', ')}`,
        ...d.lines,
      ].join('\n'),
    )
    .join('\n\n');
  const rules = [
    RULES_HEAD(langs.map((l) => LANGUAGES[l].name).join(' and ')),
    ...langs.flatMap((l) => FIELD_RULES[l](MEANING_LANGUAGES[meaning], katakana)),
    RULES_TAIL(),
  ].join('\n');
  return { system: `${rules}\n\n## Card types\n${types}\n\n${overview}`, user: input };
}

/**
 * Gemini structured output (responseSchema, OpenAPI subset): a list of items.
 * The fields are those of the card types offered, every one required (empty
 * when the chosen type does not have it): with optional fields only, models
 * sometimes wrote all the values into the first one.
 * @param {AddDeck[]} [decks]  the decks offered (default: every card type)
 */
export function addSchema(decks) {
  const used = decks ? new Set(decks.flatMap((d) => d.cardTypes)) : null;
  const fields = used
    ? [...new Set(CARD_TYPES.filter((c) => used.has(c.id)).flatMap((c) => c.fields))]
    : ALL_FIELDS;
  const item = {
    type: 'OBJECT',
    properties: {
      deck: { type: 'STRING' },
      cardType: { type: 'STRING', enum: used ? [...used] : CARD_TYPE_IDS },
      fields: {
        type: 'OBJECT',
        properties: Object.fromEntries(fields.map((f) => [f, { type: 'STRING' }])),
        required: fields,
        propertyOrdering: fields,
      },
      afterSort: { type: 'STRING', nullable: true },
      reason: { type: 'STRING' },
      duplicate: { type: 'STRING', nullable: true },
    },
    required: ['deck', 'cardType', 'fields', 'afterSort', 'reason', 'duplicate'],
  };
  return {
    type: 'OBJECT',
    properties: { items: { type: 'ARRAY', items: item }, message: { type: 'STRING' } },
    required: ['items', 'message'],
  };
}

/** Follow-up turns of one conversation (user requests and the model's JSON answers). */
export const MAX_ADD_TURNS = 30;
/** A model turn carries the whole list of items as JSON. */
const MAX_TURN_CHARS = 30_000;

/** @typedef {{role: 'user' | 'model', text: string}} AddTurn */

/**
 * generateContent body. `turns` continue the conversation after `input`: the
 * model's earlier answers (as JSON with the current items) and the user's
 * follow-up requests, ending with a user turn.
 * @param {string} input
 * @param {AddDeck[]} decks
 * @param {AddTurn[]} [turns]
 * @param {import('./context.js').AiLanguage} [meaning]  language of the Meaning fields
 * @param {boolean} [katakana]  Pronunciation in katakana, else IPA
 */
export function addCardRequest(input, decks, turns = [], meaning = 'EN', katakana = false) {
  const p = addCardPrompt(input, decks, meaning, katakana);
  return {
    systemInstruction: { parts: [{ text: p.system }] },
    contents: [{ role: 'user', text: p.user }, ...turns].map((t) => ({
      role: t.role,
      parts: [{ text: t.text }],
    })),
  };
}

/**
 * Validate an untrusted request body.
 * @param {any} body
 * @returns {{ok: true, input: string, decks: AddDeck[], turns: AddTurn[], meaning: import('./context.js').AiLanguage, katakana: boolean} | {ok: false, error: string}}
 */
export function parseAddRequest(body) {
  const input = body?.input;
  const decks = body?.decks;
  const turns = body?.turns ?? [];
  const meaning = body?.meaning ?? 'EN';
  if (!AI_LANGUAGES.includes(meaning)) return { ok: false, error: 'meaning' };
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_INPUT_CHARS)
    return { ok: false, error: 'input' };
  if (
    !Array.isArray(turns) ||
    turns.length > MAX_ADD_TURNS ||
    !turns.every(
      (/** @type {any} */ t, /** @type {number} */ i) =>
        t &&
        // alternating, starting with the model's answer to `input`
        t.role === (i % 2 === 0 ? 'model' : 'user') &&
        typeof t.text === 'string' &&
        t.text.length > 0 &&
        t.text.length <= (t.role === 'user' ? MAX_INPUT_CHARS : MAX_TURN_CHARS),
    ) ||
    (turns.length > 0 && turns.at(-1).role !== 'user')
  )
    return { ok: false, error: 'turns' };
  if (!Array.isArray(decks) || decks.length === 0 || decks.length > MAX_DECKS)
    return { ok: false, error: 'decks' };
  let size = 0;
  for (const d of decks) {
    if (
      !d ||
      typeof d.name !== 'string' ||
      typeof d.description !== 'string' ||
      !Array.isArray(d.cardTypes) ||
      d.cardTypes.length === 0 ||
      !d.cardTypes.every((/** @type {unknown} */ c) =>
        CARD_TYPE_IDS.includes(/** @type {any} */ (c)),
      ) ||
      !Array.isArray(d.lines) ||
      !d.lines.every((/** @type {unknown} */ l) => typeof l === 'string')
    )
      return { ok: false, error: 'decks' };
    size += d.name.length + d.description.length + d.lines.reduce((n, l) => n + l.length + 1, 0);
  }
  if (size > MAX_OVERVIEW_CHARS) return { ok: false, error: 'too_large' };
  return {
    ok: true,
    input: input.trim(),
    decks: decks.map((d) => ({
      name: d.name,
      description: d.description,
      cardTypes: d.cardTypes,
      lines: d.lines,
    })),
    turns: turns.map((/** @type {any} */ t) => ({ role: t.role, text: t.text })),
    meaning,
    katakana: body?.katakana === true,
  };
}

/**
 * The model's reply in a conversation: the current items and a short message.
 * Null when it is unusable (no valid item and no message). `dropped`: items over
 * MAX_ITEMS that were cut off, so the user can be told.
 * @param {string | null} text
 * @param {Array<Pick<AddDeck, 'name' | 'cardTypes'>>} decks
 * @returns {{items: AddSuggestion[], message: string, dropped: number} | null}
 */
export function parseAddReply(text, decks) {
  let a;
  try {
    a = JSON.parse(text ?? '');
  } catch {
    return null;
  }
  const items = parseAddAnswer(text, decks) ?? [];
  const message =
    typeof a?.message === 'string' ? plainSymbols(a.message).trim().slice(0, 2000) : '';
  // an empty list is a valid answer to "remove everything"; garbage is not
  const emptied = Array.isArray(a?.items) && a.items.length === 0;
  const dropped = Array.isArray(a?.items) ? Math.max(0, a.items.length - MAX_ITEMS) : 0;
  return items.length || message || emptied ? { items, message, dropped } : null;
}

/**
 * Validate the model's JSON answer: the valid items (an item with a deck that was
 * not offered, or a card type that deck does not allow, is dropped), or null
 * when none is valid.
 * @param {string | null} text
 * @param {Array<Pick<AddDeck, 'name' | 'cardTypes'>>} decks
 * @returns {AddSuggestion[] | null}
 */
export function parseAddAnswer(text, decks) {
  let a;
  try {
    a = JSON.parse(text ?? '');
  } catch {
    return null;
  }
  const raw = Array.isArray(a?.items) ? a.items : a ? [a] : [];
  const items = raw
    .slice(0, MAX_ITEMS)
    .map((/** @type {any} */ x) => parseItem(x, decks))
    .filter(/** @returns {x is AddSuggestion} */ (x) => x !== null);
  return items.length ? items : null;
}

/** Longest field value kept from the model. */
const MAX_FIELD_CHARS = 500;

/**
 * Topic as a lesson number or a few words. Models sometimes run on into noise
 * ("daily life stone0118000000…"): the words before the first token with a long
 * digit run are kept, at most three.
 * @param {string} topic
 */
export function cleanTopic(topic) {
  if (/^\d{1,3}$/.test(topic)) return topic;
  const words = [];
  for (const w of topic.split(/\s+/)) {
    if (!w || /\d{3,}/.test(w)) break;
    words.push(w);
    if (words.length === 3) break;
  }
  return words.join(' ').slice(0, 40);
}

/**
 * @param {any} a
 * @param {Array<Pick<AddDeck, 'name' | 'cardTypes'>>} decks
 * @returns {AddSuggestion | null}
 */
function parseItem(a, decks) {
  const deck = decks.find((d) => d.name === a?.deck);
  const type = cardType(a?.cardType);
  if (!deck || !type || !deck.cardTypes.includes(type.id)) return null;
  /** @type {Record<string, string>} */
  const fields = {};
  for (const f of type.fields)
    fields[f] =
      typeof a.fields?.[f] === 'string'
        ? plainSymbols(a.fields[f]).trim().slice(0, MAX_FIELD_CHARS)
        : '';
  if ('Topic' in fields) fields.Topic = cleanTopic(fields.Topic);
  if (!fields[type.main]) return null;
  return {
    deck: deck.name,
    cardType: type.id,
    fields,
    afterSort: typeof a.afterSort === 'string' && a.afterSort.trim() ? a.afterSort.trim() : null,
    reason: typeof a.reason === 'string' ? a.reason : '',
    duplicate: typeof a.duplicate === 'string' && a.duplicate.trim() ? a.duplicate.trim() : null,
  };
}
