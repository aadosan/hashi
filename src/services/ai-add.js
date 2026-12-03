/**
 * "Add with AI" (core/ai/add-card.js): the model picks a deck, a card type and
 * the fields; this service builds its view of the collection and turns an
 * accepted suggestion into notes (core/ai/placement.js):
 * - only decks marked for "Add with AI" in their options take part
 *   (Deck.aiRole: all / vocab / phrase / grammar);
 * - a deck gets the general card types of its study language
 *   (core/lang/languages.js, core/ai/card-types.js), created on first save;
 * - a word is a Recognition and a Production note, a phrase or grammar point
 *   one note; new notes go to the end of the deck in the order they are added;
 * - Production waits PRODUCTION_DELAY_DAYS after its Recognition card is first studied.
 */
import { stripHtml } from '../core/text/html.js';
import { overviewLine, tagsFor, PRODUCTION_DELAY_DAYS } from '../core/ai/placement.js';
import { CARD_TYPES, cardType, creatableNoteTypeDefs } from '../core/ai/card-types.js';
import { buildDeckTree } from '../core/model/decks.js';
import { deckLanguage, LANGUAGES } from '../core/lang/languages.js';

/** @typedef {import('../core/model/types.js').Note} Note */
/** @typedef {import('../core/model/types.js').NoteType} NoteType */
/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').Deck} Deck */
/** @typedef {import('../core/ai/add-card.js').AddSuggestion} AddSuggestion */
/** @typedef {import('../core/ai/add-card.js').AddDeck} AddDeck */
/** @typedef {import('../core/ai/card-types.js').CardType} CardType */

/** Field values of a note by field name. @param {Note} n @param {NoteType} nt */
const fieldMap = (n, nt) =>
  /** @type {Record<string, string>} */ (
    Object.fromEntries(nt.fields.map((f, i) => [f.name, n.fields[i] ?? '']))
  );

/**
 * A note type as it would be created (not saved yet).
 * @param {{name: string, fields: string[], templates: {name: string, qfmt: string, afmt: string}[], css: string}} def
 * @returns {NoteType}
 */
const draftNoteType = (def) => ({
  id: 0,
  name: def.name,
  kind: 'normal',
  fields: def.fields.map((name) => ({ name, sticky: false, rtl: false, font: 'Arial', size: 20 })),
  templates: def.templates,
  css: def.css,
  // the Library lists notes by their word (Sort only orders new notes)
  sortField: 0,
  stockKind: 0,
  updatedAt: 0,
});

/**
 * @param {import('./collection.js').CollectionService} col
 * @param {import('./ai.js').AiService} ai
 */
export function createAiAdd(col, ai) {
  async function load() {
    const [snap, settings] = await Promise.all([col.snapshot(), col.getSettings()]);
    const tree = buildDeckTree(snap.decks);
    const ntById = new Map(snap.noteTypes.map((t) => [t.id, t]));
    const deckOfNote = new Map(snap.cards.map((c) => [c.noteId, c.deckId]));
    /** existing or draft note type for a name pattern @param {RegExp} re */
    const noteTypeFor = (re) =>
      snap.noteTypes.find((t) => re.test(t.name)) ??
      (() => {
        const def = creatableNoteTypeDefs().find((d) => re.test(d.name));
        return def ? draftNoteType(def) : undefined;
      })();
    const known = new Set(
      snap.noteTypes
        .filter((t) => CARD_TYPES.some((c) => c.primary.test(t.name) || c.production?.test(t.name)))
        .map((t) => t.id),
    );
    /** @type {Map<number, Array<{note: Note, nt: NoteType, f: Record<string, string>}>>} */
    const notesByDeck = new Map();
    for (const n of snap.notes) {
      const nt = ntById.get(n.noteTypeId);
      const deckId = deckOfNote.get(n.id);
      if (!nt || deckId === undefined || !known.has(nt.id)) continue;
      notesByDeck.set(deckId, [
        ...(notesByDeck.get(deckId) ?? []),
        { note: n, nt, f: fieldMap(n, nt) },
      ]);
    }
    /** decks offered to the model: the decks marked for it in their options */
    const decks = snap.decks
      .filter((d) => !d.filtered && d.aiRole)
      .map((d) => {
        const role = /** @type {NonNullable<Deck['aiRole']>} */ (d.aiRole);
        const lang = deckLanguage(tree, d.id, settings.studyLanguage);
        return {
          deck: d,
          lang,
          role,
          cardTypes: CARD_TYPES.filter(
            (c) =>
              c.lang === lang &&
              (role === 'all' || c.kind === role) &&
              noteTypeFor(c.primary) &&
              (!c.production || noteTypeFor(c.production)),
          ),
          notes: notesByDeck.get(d.id) ?? [],
        };
      })
      .filter((d) => d.cardTypes.length > 0);
    return { settings, decks, noteTypeFor };
  }

  /** @param {Awaited<ReturnType<typeof load>>['decks'][number]} d @returns {AddDeck} */
  function describe(d) {
    const own = d.notes.filter((x) => !/Production/.test(x.nt.name));
    const name = LANGUAGES[d.lang].name;
    const kinds = {
      vocab: 'single words',
      phrase: 'phrases and set expressions',
      grammar: 'grammar points',
    };
    const keys = /** @type {[string, string]} */ (
      d.lang === 'ja' ? ['Japanese', 'English'] : ['Word', 'Meaning']
    );
    return {
      name: d.deck.name,
      description: `${name} deck, for ${d.role !== 'all' ? kinds[d.role] : 'words, phrases and grammar points'} in ${name}. Topic = a short English theme word (e.g. food, work, travel); afterSort null. Lines: ${keys[0]} | ${keys[1]} | Topic.`,
      cardTypes: d.cardTypes.map((c) => c.id),
      lines: own.map((x) => overviewLine(x.f, keys)),
    };
  }

  /**
   * Ask the model. Returns its suggestions (one per item described), its short
   * message and the decks it could choose from, with their card types. `turns`
   * continue a conversation about the same input (core/ai/add-card.js).
   * @param {string} input
   * @param {import('../core/ai/add-card.js').AddTurn[]} [turns]
   */
  async function suggest(input, turns = []) {
    const { decks, settings } = await load();
    if (!decks.length) throw new Error('no_decks');
    const { suggestions, message, dropped } = await ai.suggestCard(
      input,
      decks.map(describe),
      turns,
      settings.aiLanguage,
      // the Pronunciation field: katakana for a learner who reads Japanese, else IPA
      settings.aiKatakana || settings.aiLanguage === 'JA',
    );
    return {
      suggestions,
      message: message ?? '',
      // suggestions over MAX_ITEMS the server cut off
      dropped: dropped ?? 0,
      decks: decks.map((d) => ({ deck: d.deck, cardTypes: d.cardTypes })),
    };
  }

  /**
   * Notes to create for an (edited) suggestion, with their note type, Sort and tags.
   * @param {AddSuggestion} s
   */
  async function plan(s) {
    const { decks, noteTypeFor } = await load();
    const target = decks.find((d) => d.deck.name === s.deck);
    if (!target) throw new Error('deck');
    const type = cardType(s.cardType);
    if (!type || !target.cardTypes.includes(type)) throw new Error('card_type');
    const ntPrimary = noteTypeFor(type.primary);
    const ntProduction = type.production ? noteTypeFor(type.production) : undefined;
    if (!ntPrimary || (type.production && !ntProduction)) throw new Error('note_types');
    const fields = s.fields;
    /** @type {string[]} */
    const warnings = [];
    const word = stripHtml(fields[type.main] ?? '').trim();
    const dup = decks
      .flatMap((d) => d.notes.map((x) => ({ d, x })))
      .find(({ x }) => stripHtml(x.f.Japanese ?? x.f.Word ?? '').trim() === word);
    if (dup) warnings.push(`duplicate:${dup.d.deck.name}`);

    // in the order added: Sort in steps of 10, Production right after its Recognition
    const last = target.notes.reduce((m, x) => Math.max(m, Number(x.f.Sort) || 0), 0);
    const base = last - (last % 10);
    const sortPrimary = String(base + 10).padStart(6, '0');
    const sortProduction = ntProduction ? String(base + 15).padStart(6, '0') : '';

    // Production waits as its note type says, unless changed for this word
    const productionDays = s.productionDays ?? ntProduction?.waitFor?.days ?? PRODUCTION_DELAY_DAYS;

    /** @param {NoteType} nt @param {string} sort */
    const values = (nt, sort) =>
      nt.fields.map((f) => (f.name === 'Sort' ? sort : (fields[f.name] ?? '')));
    const topic = fields.Topic ?? '';
    const items = [
      {
        noteType: ntPrimary,
        deckId: target.deck.id,
        fields: values(ntPrimary, sortPrimary),
        tags: tagsFor(target.lang, topic, type.kind, ntProduction ? 'recognition' : null),
        position: /** @type {number | undefined} */ (undefined),
      },
    ];
    if (ntProduction)
      items.push({
        noteType: ntProduction,
        deckId: target.deck.id,
        fields: values(ntProduction, sortProduction),
        tags: tagsFor(target.lang, topic, 'vocab', 'production'),
        position: undefined,
        waitFor: { index: 0, days: productionDays },
      });
    return { items, sortPrimary, sortProduction, productionDays, warnings };
  }

  /** Create missing note types of the general deck; returns them with ids. @param {NoteType[]} types */
  async function ensureNoteTypes(types) {
    const t = col.now();
    /** @type {Map<string, NoteType>} */
    const out = new Map();
    const ops = [];
    for (const nt of types) {
      if (nt.id) continue;
      const saved = { ...nt, id: col.nextId(t), updatedAt: t };
      out.set(nt.name, saved);
      ops.push(/** @type {const} */ ({ type: 'put', collection: 'noteTypes', doc: saved }));
    }
    if (ops.length) await col.storage.write(ops);
    return out;
  }

  /** Create the notes of an accepted suggestion (one undoable step). @param {AddSuggestion} s */
  async function save(s) {
    const p = await plan(s);
    const created = await ensureNoteTypes(p.items.map((i) => i.noteType));
    const notes = await col.addNoteGroup(
      p.items.map(({ noteType, ...rest }) => ({
        ...rest,
        noteTypeId: noteType.id || /** @type {NoteType} */ (created.get(noteType.name)).id,
      })),
      { source: 'ai' },
    );
    return { ...p, created: notes };
  }

  /** How many decks "Add with AI" can add to (0: none is marked in its options). */
  async function offeredDecks() {
    return (await load()).decks.length;
  }

  return { suggest, plan, save, offeredDecks };
}

/** @typedef {ReturnType<typeof createAiAdd>} AiAdd */
