/**
 * Start studying a language in one step (Settings > Studied language): a deck
 * for it (Deck.language, offered to "Add with AI" for every kind of note), its
 * own preset (learning steps 1m 10m 1d, 10 new cards a day) and the general
 * note types of the language (core/ai/card-types.js), with Production waiting
 * for Recognition so manually added words pair up too. Undoable.
 */
import { defaultDeckConfig } from '../core/model/defaults.js';
import { generalNoteTypeDefs } from '../core/ai/card-types.js';
import { PRODUCTION_DELAY_DAYS } from '../core/ai/placement.js';
import { normalizeDeckName } from '../core/model/decks.js';

/** @typedef {import('../core/lang/languages.js').StudyLanguage} StudyLanguage */
/** @typedef {import('../core/model/types.js').NoteType} NoteType */
/** @typedef {import('../core/model/types.js').Deck} Deck */
/** @typedef {import('../storage/interface.js').WriteOp} WriteOp */

/** New cards a day of a language started here: a calm start. */
export const START_NEW_PER_DAY = 10;

/**
 * @param {import('./collection.js').CollectionService} col
 * @param {StudyLanguage} lang
 * @param {string} deckName  in the UI language, e.g. "Polski" or "ポーランド語"
 * @returns {Promise<{deckId: number, created: boolean}>}  created: false when a deck of that name existed
 */
export async function setUpLanguage(col, lang, deckName) {
  const name = normalizeDeckName(deckName);
  if (!name) throw new Error('Deck name is empty');
  const [decks, noteTypes] = await Promise.all([col.listDecks(), col.listNoteTypes()]);
  const existing = decks.find((d) => d.name.toLowerCase() === name.toLowerCase());
  const t = col.now();
  /** @type {WriteOp[]} */
  const ops = [];
  const put = (/** @type {any} */ collection, /** @type {any} */ doc) =>
    ops.push({ type: 'put', collection, doc });

  // the preset, named after the deck
  const configId = existing?.configId ?? col.nextId(t);
  if (!existing)
    put('deckConfigs', {
      ...defaultDeckConfig(t),
      id: configId,
      name,
      newPerDay: START_NEW_PER_DAY,
      learningSteps: ['1m', '10m', '1d'],
      relearningSteps: ['10m'],
    });
  /** @type {Deck} */
  const deck = existing
    ? { ...existing, updatedAt: t }
    : { id: col.nextId(t), name, configId, updatedAt: t };
  deck.language = lang;
  deck.aiRole = existing?.aiRole ?? 'all';
  put('decks', deck);

  ops.push(...languageNoteTypeOps(col, lang, noteTypes, t));

  await col.undo.write(ops, `Start ${name}`);
  return { deckId: deck.id, created: !existing };
}

/**
 * The general note types of a language that are missing (same names "Add with
 * AI" looks for), Production waiting for Recognition so manual Add pairs them.
 * @param {import('./collection.js').CollectionService} col
 * @param {StudyLanguage} lang
 * @param {NoteType[]} noteTypes
 * @param {number} t
 * @returns {WriteOp[]}
 */
function languageNoteTypeOps(col, lang, noteTypes, t) {
  const byName = new Map(noteTypes.map((nt) => [nt.name, nt]));
  /** @type {Map<string, NoteType>} */
  const made = new Map();
  for (const def of generalNoteTypeDefs(lang)) {
    if (byName.has(def.name)) continue;
    /** @type {NoteType} */
    const nt = {
      id: col.nextId(t),
      name: def.name,
      kind: 'normal',
      fields: def.fields.map((f) => ({
        name: f,
        sticky: false,
        rtl: false,
        font: 'Arial',
        size: 20,
      })),
      templates: def.templates,
      css: def.css,
      // the Library lists notes by their word (Sort only orders new notes)
      sortField: 0,
      stockKind: 0,
      updatedAt: t,
    };
    made.set(def.name, nt);
  }
  // Production waits for the Recognition note with the same Word (manual Add pairs by the first field)
  const [recognition, production] = generalNoteTypeDefs(lang).map(
    (d) => made.get(d.name) ?? byName.get(d.name),
  );
  const prod = production && made.get(production.name);
  if (prod && recognition)
    prod.waitFor = { noteTypeId: recognition.id, days: PRODUCTION_DELAY_DAYS };
  return [...made.values()].map((doc) => ({ type: 'put', collection: 'noteTypes', doc }));
}

/**
 * A deck the user creates gets the studied language (Settings), "Add with AI"
 * for every kind of note and the language's note types. No preset of its own.
 * One undo step with the deck.
 * @param {import('./collection.js').CollectionService} col
 * @param {string} rawName
 * @returns {Promise<number>}  the deck's id
 */
export async function createStudyDeck(col, rawName) {
  const { studyLanguage: lang } = await col.getSettings();
  const ops = languageNoteTypeOps(col, lang, await col.listNoteTypes(), col.now());
  return col.createDeck(rawName, { deck: { language: lang, aiRole: 'all' }, ops });
}
