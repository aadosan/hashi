/**
 * Card types "Add with AI" can create, per study language. A card type maps to
 * one note type, or to a Recognition + Production pair for words. Every
 * language has the same three general types (vocab, phrase, grammar), created
 * on first use: Japanese with the Japanese / Reading / Romaji / English fields
 * the pronunciation reads, other languages with Word / Meaning / examples.
 */
import { LANGUAGES } from '../lang/languages.js';

/** @typedef {import('../lang/languages.js').StudyLanguage} StudyLanguage */
/** @typedef {'general'} Family */
/** @typedef {'vocab' | 'phrase' | 'grammar'} CardKind */

/**
 * @typedef {object} CardType
 * @property {string} id
 * @property {Family} family
 * @property {StudyLanguage} lang
 * @property {CardKind} kind
 * @property {string} label            shown to the model and in the UI
 * @property {string[]} fields         filled by the model (Sort is set by the app)
 * @property {string} main             the field with the word in the studied language
 * @property {string} meaning          the field with its meaning
 * @property {RegExp} primary          name of the (Recognition) note type
 * @property {RegExp} [production]     name of the Production note type of a pair
 */

/** Fields of the general types of languages other than Japanese, per kind. */
// Pronunciation: the word in katakana for learners who read Japanese (Settings.aiKatakana)
const GENERAL_FIELDS = {
  vocab: [
    'Word',
    'Pronunciation',
    'Meaning',
    'Grammar',
    'Example',
    'ExampleMeaning',
    'Topic',
    'Notes',
  ],
  phrase: ['Word', 'Pronunciation', 'Meaning', 'Topic', 'Notes'],
  grammar: ['Word', 'Pronunciation', 'Meaning', 'Example', 'ExampleMeaning', 'Topic', 'Notes'],
};

/** Note type names of the general types: "Polish Vocab — Recognition", ... @param {StudyLanguage} lang */
const generalNames = (lang) => {
  const name = LANGUAGES[lang].name;
  return {
    recognition: `${name} Vocab — Recognition`,
    production: `${name} Vocab — Production`,
    phrase: `${name} Phrase`,
    grammar: `${name} Grammar`,
  };
};

/** @param {string} s */
const exactly = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

/**
 * The general card types of a language other than Japanese.
 * @param {StudyLanguage} lang
 * @returns {CardType[]}
 */
function generalTypes(lang) {
  const n = generalNames(lang);
  const name = LANGUAGES[lang].name;
  const base = { family: /** @type {const} */ ('general'), lang, main: 'Word', meaning: 'Meaning' };
  return [
    {
      ...base,
      id: `${lang}-vocab`,
      kind: 'vocab',
      label: `${name} Vocab (Recognition + Production)`,
      fields: GENERAL_FIELDS.vocab,
      primary: exactly(n.recognition),
      production: exactly(n.production),
    },
    {
      ...base,
      id: `${lang}-phrase`,
      kind: 'phrase',
      label: `${name} Phrase`,
      fields: GENERAL_FIELDS.phrase,
      primary: exactly(n.phrase),
    },
    {
      ...base,
      id: `${lang}-grammar`,
      kind: 'grammar',
      label: `${name} Grammar`,
      fields: GENERAL_FIELDS.grammar,
      primary: exactly(n.grammar),
    },
  ];
}

/** Fields of the Japanese types (core/ai/tts.js reads Japanese with its Reading). */
const JAPANESE_FIELDS = {
  vocab: ['Japanese', 'Reading', 'Romaji', 'English', 'Topic', 'Notes'],
  phrase: ['Japanese', 'Reading', 'Romaji', 'English', 'Topic', 'Notes'],
  grammar: [
    'Japanese',
    'Reading',
    'Romaji',
    'English',
    'Example',
    'ExampleEnglish',
    'Topic',
    'Notes',
  ],
};

/** Note type names of the Japanese types. */
const JAPANESE_NAMES = {
  recognition: 'Japanese Vocab — Recognition (JP→EN)',
  production: 'Japanese Vocab — Production (EN→JP)',
  phrase: 'Japanese Phrase',
  grammar: 'Japanese Grammar',
};

/** @returns {CardType[]} */
function japaneseTypes() {
  const base = {
    family: /** @type {const} */ ('general'),
    lang: /** @type {StudyLanguage} */ ('ja'),
    main: 'Japanese',
    meaning: 'English',
  };
  return [
    {
      ...base,
      id: 'ja-vocab',
      kind: 'vocab',
      label: 'Japanese Vocab (Recognition + Production)',
      fields: JAPANESE_FIELDS.vocab,
      primary: exactly(JAPANESE_NAMES.recognition),
      production: exactly(JAPANESE_NAMES.production),
    },
    {
      ...base,
      id: 'ja-phrase',
      kind: 'phrase',
      label: 'Japanese Phrase',
      fields: JAPANESE_FIELDS.phrase,
      primary: exactly(JAPANESE_NAMES.phrase),
    },
    {
      ...base,
      id: 'ja-grammar',
      kind: 'grammar',
      label: 'Japanese Grammar',
      fields: JAPANESE_FIELDS.grammar,
      primary: exactly(JAPANESE_NAMES.grammar),
    },
  ];
}

/** @type {CardType[]} */
export const CARD_TYPES = [...japaneseTypes(), ...generalTypes('pl'), ...generalTypes('en')];

export const CARD_TYPE_IDS = CARD_TYPES.map((c) => c.id);

/** @param {string} id */
export const cardType = (id) => CARD_TYPES.find((c) => c.id === id);

/** Every field any card type uses (the model's answer schema). */
export const ALL_FIELDS = [...new Set(CARD_TYPES.flatMap((c) => c.fields))];

const META = '<div class="meta">{{Topic}}</div>';
const BACK_COMMON = `{{#Reading}}<div class="reading">{{Reading}}</div>{{/Reading}}
{{#Romaji}}<div class="romaji">{{Romaji}}</div>{{/Romaji}}`;

/** Look of the Japanese note types. */
const JAPANESE_CSS = `.card { font-family: system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic", sans-serif;
  font-size: 20px; text-align: center; line-height: 1.5; }
.jp { font-size: 36px; font-weight: 600; }
.reading { font-size: 18px; color: #888; margin-top: 2px; }
.romaji { font-size: 15px; color: #999; }
.english { font-size: 22px; margin-top: 8px; }
.notes { margin-top: 12px; font-size: 16px; color: #666; }
.meta { margin-top: 16px; font-size: 12px; color: #aaa; }`;

/**
 * Definitions of the Japanese note types (name, fields, templates, CSS); Sort
 * keeps the order they were added in.
 * @returns {Array<{name: string, fields: string[], templates: {name: string, qfmt: string, afmt: string}[], css: string}>}
 */
function japaneseNoteTypeDefs() {
  const fields = [...JAPANESE_FIELDS.vocab, 'Sort'];
  const css = JAPANESE_CSS;
  return [
    {
      name: JAPANESE_NAMES.recognition,
      fields,
      css,
      templates: [
        {
          name: 'Recognition',
          qfmt: '<div class="jp">{{Japanese}}</div>',
          afmt: `{{FrontSide}}<hr>
${BACK_COMMON}
<div class="english">{{English}}</div>
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}
${META}`,
        },
      ],
    },
    {
      name: JAPANESE_NAMES.production,
      fields,
      css,
      templates: [
        {
          name: 'Production',
          qfmt: '<div class="english">{{English}}</div>',
          afmt: `{{FrontSide}}<hr>
<div class="jp">{{Japanese}}</div>
${BACK_COMMON}
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}
${META}`,
        },
      ],
    },
    {
      name: JAPANESE_NAMES.phrase,
      fields,
      css,
      templates: [
        {
          name: 'Phrase',
          qfmt: '<div class="jp">{{Japanese}}</div>',
          afmt: `{{FrontSide}}<hr>
${BACK_COMMON}
{{#English}}<div class="english">{{English}}</div>{{/English}}
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}
<div class="meta">Phrase · {{Topic}}</div>`,
        },
      ],
    },
    {
      name: JAPANESE_NAMES.grammar,
      fields: [...JAPANESE_FIELDS.grammar, 'Sort'],
      css,
      templates: [
        {
          name: 'Grammar',
          qfmt: '<div class="jp">{{Japanese}}</div>',
          afmt: `{{FrontSide}}<hr>
${BACK_COMMON}
<div class="english">{{English}}</div>
{{#Example}}<div class="reading">{{Example}}</div>{{/Example}}
{{#ExampleEnglish}}<div class="romaji">{{ExampleEnglish}}</div>{{/ExampleEnglish}}
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}
<div class="meta">Grammar · {{Topic}}</div>`,
        },
      ],
    },
  ];
}

/** Look of the general note types of other languages. */
export const GENERAL_CSS = `.card { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 20px;
  text-align: center; line-height: 1.5; }
.word { font-size: 32px; font-weight: 600; }
.pron { font-size: 18px; color: #888; margin-top: 2px; }
.meaning { font-size: 24px; }
.grammar { color: #888; font-size: 16px; margin-top: 4px; }
.example { margin-top: 16px; font-size: 18px; }
.example .tr { color: #888; }
.notes { margin-top: 12px; font-size: 16px; color: #666; }
.meta { margin-top: 16px; font-size: 12px; color: #aaa; }`;

const GENERAL_BACK = `{{#Grammar}}<div class="grammar">{{Grammar}}</div>{{/Grammar}}
{{#Example}}<div class="example">{{Example}}<br><span class="tr">{{ExampleMeaning}}</span></div>{{/Example}}
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}`;

/**
 * Definitions of the general note types of a language (Sort keeps the order
 * they were added in).
 * @param {StudyLanguage} lang
 * @returns {Array<{name: string, fields: string[], templates: {name: string, qfmt: string, afmt: string}[], css: string}>}
 */
export function generalNoteTypeDefs(lang) {
  if (lang === 'ja') return japaneseNoteTypeDefs();
  const n = generalNames(lang);
  const vocab = [...GENERAL_FIELDS.vocab, 'Sort'];
  return [
    {
      name: n.recognition,
      fields: vocab,
      css: GENERAL_CSS,
      templates: [
        {
          name: 'Recognition',
          qfmt: '<div class="word">{{Word}}</div>',
          afmt: `{{FrontSide}}
{{#Pronunciation}}<div class="pron">{{Pronunciation}}</div>{{/Pronunciation}}<hr id="answer">
<div class="meaning">{{Meaning}}</div>
${GENERAL_BACK}
<div class="meta">{{Topic}}</div>`,
        },
      ],
    },
    {
      name: n.production,
      fields: vocab,
      css: GENERAL_CSS,
      templates: [
        {
          name: 'Production',
          qfmt: '<div class="meaning">{{Meaning}}</div>',
          afmt: `{{FrontSide}}<hr id="answer">
<div class="word">{{Word}}</div>
{{#Pronunciation}}<div class="pron">{{Pronunciation}}</div>{{/Pronunciation}}
${GENERAL_BACK}
<div class="meta">{{Topic}}</div>`,
        },
      ],
    },
    {
      name: n.phrase,
      fields: [...GENERAL_FIELDS.phrase, 'Sort'],
      css: GENERAL_CSS,
      templates: [
        {
          name: 'Phrase',
          qfmt: '<div class="word">{{Word}}</div>',
          afmt: `{{FrontSide}}
{{#Pronunciation}}<div class="pron">{{Pronunciation}}</div>{{/Pronunciation}}<hr id="answer">
<div class="meaning">{{Meaning}}</div>
{{#Notes}}<div class="notes">{{Notes}}</div>{{/Notes}}
<div class="meta">Phrase · {{Topic}}</div>`,
        },
      ],
    },
    {
      name: n.grammar,
      fields: [...GENERAL_FIELDS.grammar, 'Sort'],
      css: GENERAL_CSS,
      templates: [
        {
          name: 'Grammar',
          qfmt: '<div class="word">{{Word}}</div>',
          afmt: `{{FrontSide}}
{{#Pronunciation}}<div class="pron">{{Pronunciation}}</div>{{/Pronunciation}}<hr id="answer">
<div class="meaning">{{Meaning}}</div>
${GENERAL_BACK}
<div class="meta">Grammar · {{Topic}}</div>`,
        },
      ],
    },
  ];
}

/** Every note type "Add with AI" may create on first use. */
export const creatableNoteTypeDefs = () => [
  ...generalNoteTypeDefs('ja'),
  ...generalNoteTypeDefs('pl'),
  ...generalNoteTypeDefs('en'),
];
