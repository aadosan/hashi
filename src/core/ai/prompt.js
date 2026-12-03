/**
 * Gemini request bodies for the AI assistant (SPEC §11). Pure: used by the Netlify
 * Function, which owns the prompts so the client only sends card context and turns.
 * REST shape: https://ai.google.dev/api/generate-content (no temperature/top_p,
 * which current models ignore; the last turn must be a user turn).
 */
import { AI_ACTIONS, AI_LANGUAGES } from './context.js';
import { AI_MODEL_CHOICES } from './models.js';
import { PLAIN_SYMBOLS_RULE } from './latex.js';
import { LANGUAGES, isStudyLanguage } from '../lang/languages.js';

/** @typedef {import('./context.js').AiContext} AiContext */
/** @typedef {import('./context.js').AiAction} AiAction */
/** @typedef {{role: 'user' | 'model', text: string}} AiTurn */

export const MAX_TURNS = 20;
export const MAX_TURN_CHARS = 4000;
export const MAX_FIELDS = 30;

const LANGUAGE_NAMES = { PL: 'Polish', EN: 'English', JA: 'Japanese' };

const ACTION_PROMPTS = {
  explain:
    'Explain the usage of the word, phrase or concept on this card: meaning, nuance, typical contexts, register, and common mistakes a learner makes. Be concise.',
  examples: [
    'Give 5 more natural example sentences that use the word, phrase or concept on this card, from simple to more advanced, as a numbered list.',
    'For Japanese, every example has the same four lines, always all four, in this order:',
    '1. the sentence written normally, with kanji (bold the word from the card);',
    '2. the whole sentence in kana: kanji turned into hiragana, katakana words kept in katakana;',
    '3. the whole sentence in Hepburn romaji;',
    '4. a short translation or explanation.',
    'Put each of the four on its own line, without labels. For other languages, give the sentence and its translation.',
  ].join('\n'),
  improve: [
    'This card is a leech: the learner keeps forgetting it. Help fix the card itself.',
    '1. Why: in one or two sentences, the most likely reason (for example two similar words confused, too much on one card, missing context, an ambiguous prompt, or a reading mixed up with the meaning).',
    "2. Better card: for each field that should change, the field name in bold and the new value on the next line, ready to paste. Keep the note's format and conventions; change only what helps.",
    '3. If it helps: a short memory hook, or how to tell it apart from the word it is confused with. If two cards would work better than one, say so and give both.',
    'Be concise.',
  ].join('\n'),
  kanji: [
    'Break down every kanji in the Japanese word or phrase being studied on this card (the main term, not example sentences), in order, each kanji once, as a short section with the kanji as its heading. For each kanji give:',
    "- Meaning: its core meaning(s); on'yomi in katakana and kun'yomi in hiragana (the common ones); which reading it has in this word.",
    "- Parts: the radical (部首) with its Japanese name and meaning, and the other components with their meanings. If the kanji is a phono-semantic compound (形声文字), name the semantic part and the phonetic part, say which on'yomi the phonetic part gives, and name one or two other kanji with the same phonetic part and reading. Otherwise say what kind it is (pictograph, simple or compound ideograph) and how its parts give the meaning. Only state origins you are sure of; when the modern shape hides the historical origin, say so briefly.",
    '- Mnemonic: one short, vivid story that ties the parts to the meaning (and the phonetic part to the reading, when there is one). Label it as a memory aid, not as etymology.',
    '- Another word: one other common word written with this kanji (check that it really is), with reading and meaning.',
    'End with one line on how the kanji meanings combine into the meaning of the word. If the term has no kanji, say so in one sentence.',
  ].join('\n'),
  grammar: [
    'Show the forms of the word or phrase being studied on this card, the way a learner needs them. Only what applies to this word; compact Markdown tables. Mark irregular or surprising forms.',
    'End with one short line on pronunciation where a learner is likely to trip.',
  ].join('\n'),
};

/**
 * Prompts that differ for a study language other than Japanese (Japanese keeps
 * ACTION_PROMPTS, so its cached answers stay valid).
 * @type {Partial<Record<import('../lang/languages.js').StudyLanguage, Partial<Record<AiAction, string>>>>}
 */
const LANGUAGE_PROMPTS = {
  pl: {
    grammar: [
      'Show the forms of the Polish word or phrase being studied on this card, the way a learner needs them. Only the parts that apply; compact Markdown tables; mark irregular or surprising forms.',
      '- Noun: gender (for masculine: personal, animate or inanimate), then one table of all seven cases, singular and plural, with the Polish case names (Mianownik, Dopełniacz, Celownik, Biernik, Narzędnik, Miejscownik, Wołacz) and the question each answers (kto? co?, ...).',
      '- Verb: aspect and its aspect pair; the present tense (imperfective) or the simple future (perfective) for all persons; the past tense (ja, ty, on / ona / ono, my, wy, oni / one, with the masculine and feminine forms); the imperative (ty, wy); the case the verb takes and its usual prepositions.',
      '- Adjective: the forms by gender and number in the Mianownik, then the comparative and superlative.',
      '- A set phrase: which parts change and how, with one example.',
      'End with one short line on pronunciation where a learner is likely to trip (stress on the second-to-last syllable, sz / ś, rz / ż, ą / ę, consonant clusters).',
    ].join('\n'),
  },
  en: {
    grammar: [
      'Show the forms of the English word or phrase being studied on this card, the way a learner needs them. Only the parts that apply; compact Markdown tables; mark irregular forms.',
      '- Pronunciation: IPA (US, and UK when it differs) and the stressed syllable.',
      '- Noun: the plural, countable or uncountable, and the usual articles and collocations.',
      '- Verb: base form, third person singular, past simple, past participle and -ing form; the patterns it takes (+ to-infinitive, + -ing, + object, prepositions) and common phrasal verbs.',
      '- Adjective or adverb: comparative and superlative, and the prepositions it takes.',
      'One short example sentence per pattern.',
    ].join('\n'),
  },
};

/**
 * The prompt of a preset action for the language being studied.
 * @param {Exclude<AiAction, 'ask'>} action
 * @param {AiContext} ctx
 */
export function actionPrompt(action, ctx) {
  const study = ctx.study ?? 'ja';
  const own = LANGUAGE_PROMPTS[study]?.[action];
  if (own) return own;
  if (action === 'examples' && study !== 'ja')
    return [
      `Give 5 more natural example sentences in ${LANGUAGES[study].name} that use the word, phrase or concept on this card, from simple to more advanced, as a numbered list.`,
      ctx.katakana
        ? `Every example has three lines: the sentence in ${LANGUAGES[study].name} (bold the word from the card); the pronunciation of the whole sentence in katakana; its translation into ${LANGUAGE_NAMES[ctx.language]}. No labels.`
        : `Every example has two lines: the sentence in ${LANGUAGES[study].name} (bold the word from the card), then its translation into ${LANGUAGE_NAMES[ctx.language]}. No labels.`,
    ].join('\n');
  return ACTION_PROMPTS[action];
}

/**
 * What the assistant is told about a type-in-the-answer card.
 * @param {import('./context.js').TypeAnswer} t
 */
function typeAnswerLines(t) {
  return [
    '',
    `This card asks the learner to type the answer from memory before seeing the back. It checks the field "${t.field}"; the expected answer is:`,
    t.expected,
    t.typed
      ? `The learner typed (compare it with the expected answer when relevant):\n${t.typed}`
      : 'The learner typed nothing.',
  ].join('\n');
}

/**
 * @param {AiContext} ctx
 */
export function systemInstruction(ctx) {
  const fields = ctx.fields.map((f) => `${f.name}: ${f.value}`).join('\n');
  const studied =
    ctx.study && ctx.study !== 'ja' ? `The learner is studying ${LANGUAGES[ctx.study].name}. ` : '';
  return [
    'You are a concise tutor inside a spaced-repetition flashcard app.',
    `${studied}Answer in ${LANGUAGE_NAMES[ctx.language]}. Keep words and examples in the language being studied, and explain them in ${LANGUAGE_NAMES[ctx.language]}.`,
    ctx.katakana &&
      `Give the pronunciation in katakana, the way a Japanese speaker would read it aloud, of everything you write in ${LANGUAGES[/** @type {import('../lang/languages.js').StudyLanguage} */ (ctx.study)].name}: of every whole sentence (not only the word from the card), every phrase and every single word, also in tables and lists. Put it in full-width brackets right after the text, e.g. Dzień dobry, pani Anno!（ジェン・ドブリ、パニ・アンノ！）, unless the format asks for it on its own line.`,
    'Format the answer as Markdown (short paragraphs, lists, bold for key terms). No preamble.',
    PLAIN_SYMBOLS_RULE,
    '',
    `Deck: ${ctx.deck}`,
    `Card kind: ${ctx.kind}`,
    'Card fields:',
    fields,
    ctx.typeAnswer && typeAnswerLines(ctx.typeAnswer),
  ]
    .filter((line) => typeof line === 'string')
    .join('\n');
}

/**
 * Build the generateContent body.
 * @param {AiAction} action
 * @param {AiContext} ctx
 * @param {AiTurn[]} turns  for 'ask': the conversation, ending with the user's question
 */
export function geminiRequest(action, ctx, turns) {
  const history =
    action === 'ask'
      ? turns
      : [{ role: /** @type {const} */ ('user'), text: actionPrompt(action, ctx) }];
  return {
    systemInstruction: { parts: [{ text: systemInstruction(ctx) }] },
    contents: history.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
  };
}

/** Type-answer part of a request context. @param {any} t */
const validTypeAnswer = (t) =>
  t &&
  typeof t === 'object' &&
  typeof t.field === 'string' &&
  t.field.length <= 200 &&
  typeof t.expected === 'string' &&
  t.expected.length <= MAX_TURN_CHARS &&
  typeof t.typed === 'string' &&
  t.typed.length <= MAX_TURN_CHARS;

/**
 * Validate an untrusted request body from the client.
 * @param {any} body
 * @returns {{ok: true, action: AiAction, context: AiContext, turns: AiTurn[], modelChoice: import('./models.js').AiModelChoice} | {ok: false, error: string}}
 */
export function parseAiRequest(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body' };
  const { action, context, turns = [], modelChoice = 'auto' } = body;
  if (!AI_ACTIONS.includes(action)) return { ok: false, error: 'action' };
  if (!AI_MODEL_CHOICES.includes(modelChoice)) return { ok: false, error: 'model' };
  if (
    !context ||
    typeof context.deck !== 'string' ||
    typeof context.kind !== 'string' ||
    !AI_LANGUAGES.includes(context.language) ||
    (context.study !== undefined && !isStudyLanguage(context.study)) ||
    !Array.isArray(context.fields) ||
    context.fields.length > MAX_FIELDS ||
    !context.fields.every(
      (/** @type {any} */ f) =>
        f &&
        typeof f.name === 'string' &&
        typeof f.value === 'string' &&
        f.name.length <= 200 &&
        f.value.length <= MAX_TURN_CHARS,
    ) ||
    (context.typeAnswer !== undefined && !validTypeAnswer(context.typeAnswer))
  )
    return { ok: false, error: 'context' };
  if (
    !Array.isArray(turns) ||
    turns.length > MAX_TURNS ||
    !turns.every(
      (/** @type {any} */ t) =>
        t &&
        (t.role === 'user' || t.role === 'model') &&
        typeof t.text === 'string' &&
        t.text.length > 0 &&
        t.text.length <= MAX_TURN_CHARS,
    )
  )
    return { ok: false, error: 'turns' };
  if (action === 'ask' && turns.at(-1)?.role !== 'user') return { ok: false, error: 'turns' };
  return {
    ok: true,
    action,
    context: {
      deck: context.deck.slice(0, 200),
      kind: context.kind.slice(0, 100),
      language: context.language,
      ...(context.study && context.study !== 'ja' ? { study: context.study } : {}),
      ...(context.study && context.study !== 'ja' && context.katakana === true
        ? { katakana: /** @type {const} */ (true) }
        : {}),
      fields: context.fields.map((/** @type {any} */ f) => ({ name: f.name, value: f.value })),
      ...(context.typeAnswer
        ? {
            typeAnswer: {
              field: context.typeAnswer.field,
              expected: context.typeAnswer.expected,
              typed: context.typeAnswer.typed,
            },
          }
        : {}),
    },
    turns: turns.map((/** @type {any} */ t) => ({ role: t.role, text: t.text })),
    modelChoice,
  };
}

/**
 * Text of the first candidate, or null when the model returned nothing usable
 * (blocked by safety settings, empty).
 * @param {any} data  generateContent response JSON
 */
export function answerText(data) {
  return chunkText(data).trim() || null;
}

/**
 * Text of one streamed chunk (streamGenerateContent), untrimmed so the pieces
 * join up; thinking parts are left out.
 * @param {any} data
 */
export function chunkText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((/** @type {any} */ p) => typeof p.text === 'string' && !p.thought)
    .map((/** @type {any} */ p) => p.text)
    .join('');
}
