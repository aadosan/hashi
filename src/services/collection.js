/**
 * Collection service: the only place that combines storage with core logic.
 * UI code calls these functions; it never touches storage directly.
 * Real time is read here (via the injected `now`) and converted to the study clock.
 */
import { createUndoStack } from './undo.js';
import { withDefaults } from './settings.js';
import { createIdGenerator, newGuid } from '../core/model/ids.js';
import { stockNoteType, CARD_KINDS } from '../core/model/builtin-notetypes.js';
import { defaultDeckConfig, DEFAULT_CONFIG_ID, DEFAULT_DECK_ID } from '../core/model/defaults.js';
import {
  normalizeDeckName,
  ancestorNames,
  buildDeckTree,
  subtreeIds,
} from '../core/model/decks.js';
import { requiredOrds, diffCards } from '../core/cardgen/generate.js';
import { newCardState } from '../core/sched/fsrs.js';
import { clockAt, activeFreeze, studyTime } from '../core/sched/clock.js';
import {
  freeze,
  unfreeze,
  freezeSince,
  defaultAwaySince,
  isLongFreeze,
  inCatchUp,
} from '../core/sched/freeze.js';
import { dayNumber, DAY_MS, DEFAULT_ROLLOVER_HOUR, setTimeZone } from '../core/sched/day.js';
import { stripHtml } from '../core/text/html.js';
import { forgetCard } from '../core/sched/forget.js';
import { moveToPlace } from '../core/sched/new-place.js';
import {
  recoveryLimits,
  reviewBacklog,
  averageDailyReviews,
  shouldOfferRecovery,
} from '../core/sched/recovery.js';
import { duplicateNoteTypeIds } from '../core/model/notetype-duplicates.js';
import { deckCounts, totalCounts as totalCountsOf } from '../core/sched/queue.js';

/** @typedef {import('../storage/interface.js').Storage} Storage */
/** @typedef {import('../storage/interface.js').WriteOp} WriteOp */
/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').Note} Note */
/** @typedef {import('../core/model/types.js').NoteType} NoteType */
/** @typedef {import('../core/model/types.js').Deck} Deck */
/** @typedef {import('../core/model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('./settings.js').Settings} Settings */

/** @param {any} doc @param {import('../storage/interface.js').Collection} collection */
const put = (collection, doc) => /** @type {WriteOp} */ ({ type: 'put', collection, doc });
/** @param {import('../storage/interface.js').Collection} collection @param {number | string} id */
const del = (collection, id) => /** @type {WriteOp} */ ({ type: 'delete', collection, id });

/**
 * Split, trim and de-duplicate tags (case-insensitive, first spelling wins).
 * @param {string[] | string} tags
 */
export function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : tags.split(/\s+/);
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const t of list.map((x) => x.trim()).filter(Boolean)) {
    const k = t.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

/**
 * @param {Storage} storage
 * @param {{now?: () => number, seedDefaults?: boolean}} [options]
 *   seedDefaults: false defers ensureDefaults() to the caller (first sync pending)
 */
export async function createCollection(
  storage,
  { now = () => Date.now(), seedDefaults = true } = {},
) {
  const undo = createUndoStack(storage, now);

  // Seed id generator and new-card position from existing data.
  const [allDecks, allNoteTypes, allNotes, allCards] = await Promise.all([
    storage.list('decks'),
    storage.list('noteTypes'),
    storage.list('notes'),
    storage.list('cards'),
  ]);
  const maxId = Math.max(
    0,
    ...[allDecks, allNoteTypes, allNotes, allCards].flat().map((d) => /** @type {any} */ (d).id),
  );
  const nextId = createIdGenerator(maxId);
  let nextPosition = Math.max(0, ...allCards.map((c) => /** @type {Card} */ (c).position)) + 1;

  if (seedDefaults) await ensureDefaults();

  /** Called once the first sync is done when createCollection deferred the defaults. */
  async function afterFirstSync() {
    const cards = /** @type {Card[]} */ (await storage.list('cards'));
    for (const c of cards) if (c.position >= nextPosition) nextPosition = c.position + 1;
    await ensureDefaults();
  }

  /**
   * Create the Default deck and preset, the stock note types and settings when
   * missing. Before the first sync of a device the local cache is empty, so this
   * must wait for it (otherwise duplicates and stale defaults reach the server).
   */
  async function ensureDefaults() {
    /** @type {WriteOp[]} */
    const ops = [];
    const t = now();
    if (!(await storage.get('deckConfigs', DEFAULT_CONFIG_ID)))
      ops.push(put('deckConfigs', defaultDeckConfig(t)));
    if (!(await storage.get('decks', DEFAULT_DECK_ID))) {
      ops.push(
        put('decks', {
          id: DEFAULT_DECK_ID,
          name: 'Default',
          configId: DEFAULT_CONFIG_ID,
          updatedAt: t,
        }),
      );
    }
    const types = /** @type {NoteType[]} */ (await storage.list('noteTypes'));
    for (const kind of CARD_KINDS) {
      if (!types.some((nt) => nt.stockKind === kind.stockKind)) {
        ops.push(put('noteTypes', stockNoteType(kind.stockKind, nextId(t), t)));
      }
    }
    if (!(await storage.get('settings', 'main')))
      ops.push(put('settings', withDefaults({ updatedAt: t })));
    await storage.write(ops);
  }

  // ---------- settings & clock ----------

  async function getSettings() {
    return withDefaults(/** @type {Partial<Settings>} */ (await storage.get('settings', 'main')));
  }

  /** @param {Partial<Settings>} patch */
  async function updateSettings(patch) {
    const s = { ...(await getSettings()), ...patch, updatedAt: now() };
    await storage.write([put('settings', s)]);
    if ('timeZone' in patch) setTimeZone(s.timeZone);
    return s;
  }

  /**
   * Count study days in the collection's time zone. A collection without one gets
   * this device's zone, but only with complete data (`seed`), so a device that has
   * not pulled yet does not overwrite a zone set elsewhere.
   * @param {boolean} seed
   */
  async function ensureTimeZone(seed) {
    let s = await getSettings();
    if (!s.timeZone && seed) {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zone) s = await updateSettings({ timeZone: zone });
    }
    setTimeZone(s.timeZone);
  }

  /** Clock snapshot for the current moment. */
  async function clock() {
    const s = await getSettings();
    return {
      ...clockAt(now(), s.freezePeriods),
      periods: s.freezePeriods,
      catchUp: inCatchUp(s.freezePeriods, now(), s.catchUpDays),
    };
  }

  /** Newest revlog timestamp across all cards (real ms), or null. */
  async function lastReviewReal() {
    let last = null;
    for (const c of /** @type {Card[]} */ (await storage.list('cards'))) {
      for (const e of c.revlog) if (e.rating > 0 && (last === null || e.t > last)) last = e.t;
    }
    return last;
  }

  async function freezeInfo() {
    const s = await getSettings();
    const t = now();
    const active = activeFreeze(s.freezePeriods);
    const last = await lastReviewReal();
    const ends = s.freezePeriods.map((p) => p.end ?? 0);
    const lastEnd = ends.length ? Math.max(...ends) : null;
    return {
      frozen: active !== null,
      active,
      longFreeze: isLongFreeze(active, t),
      catchUp: inCatchUp(s.freezePeriods, t, s.catchUpDays),
      catchUpDays: s.catchUpDays,
      catchUpEndsAt: lastEnd === null ? null : lastEnd + s.catchUpDays * DAY_MS,
      lastReviewReal: last,
      awaySinceDefault: defaultAwaySince(last, t),
    };
  }

  /**
   * Backlog recovery: the plan running today, or an offer when the overdue
   * reviews pile up (core/sched/recovery.js).
   */
  async function recoveryInfo() {
    const s = await getSettings();
    const t = now();
    const clock = clockAt(t, s.freezePeriods);
    // study day (04:00 in the collection's zone): "Not now" hides the offer until it changes
    const day = dayNumber(clock.study, DEFAULT_ROLLOVER_HOUR);
    if (clock.frozen) return { active: null, offer: null, day };
    const cards = /** @type {Card[]} */ (await storage.list('cards'));
    const active = recoveryLimits(
      s.recovery,
      cards,
      s.freezePeriods,
      clock.study,
      DEFAULT_ROLLOVER_HOUR,
    );
    if (active) return { active, offer: null, day };
    // a plan that is over (last day passed, caught up, or the study clock moved) is
    // cleared, so a later clock change cannot bring it back
    if (s.recovery) await endRecovery().catch(() => {});
    const backlog = reviewBacklog(cards, clock.study, DEFAULT_ROLLOVER_HOUR);
    const average = averageDailyReviews(cards, t);
    return {
      active: null,
      offer: shouldOfferRecovery(backlog, average) ? { ...backlog, average } : null,
      day,
    };
  }

  /** @param {number} days */
  async function startRecovery(days) {
    const s = await getSettings();
    const study = clockAt(now(), s.freezePeriods).study;
    const cards = /** @type {Card[]} */ (await storage.list('cards'));
    const { overdue } = reviewBacklog(cards, study, DEFAULT_ROLLOVER_HOUR);
    await updateSettings({
      recovery: { startDay: dayNumber(study, DEFAULT_ROLLOVER_HOUR), days, backlog: overdue },
    });
  }

  async function endRecovery() {
    await updateSettings({ recovery: null });
  }

  async function freezeNow() {
    const s = await getSettings();
    await updateSettings({ freezePeriods: freeze(s.freezePeriods, now()) });
  }

  async function unfreezeNow() {
    const s = await getSettings();
    await updateSettings({ freezePeriods: unfreeze(s.freezePeriods, now()) });
  }

  /** @param {number} startReal */
  async function freezeAwaySince(startReal) {
    const s = await getSettings();
    const periods = freezeSince(s.freezePeriods, startReal, now(), await lastReviewReal());
    await updateSettings({ freezePeriods: periods });
    return periods[periods.length - 1];
  }

  // ---------- decks ----------

  async function listDecks() {
    return /** @type {Deck[]} */ (await storage.list('decks'));
  }

  /**
   * Create a deck (and any missing parents). Returns the deck id; an existing
   * deck with the same name is returned as is.
   * @param {string} rawName
   * @param {{deck?: Partial<Pick<Deck, 'language' | 'aiRole'>>, ops?: WriteOp[]}} [o]
   *   fields for the new decks, and writes that go into the same undo step
   */
  async function createDeck(rawName, o = {}) {
    const name = normalizeDeckName(rawName);
    if (!name) throw new Error('Deck name is empty');
    const decks = await listDecks();
    const byName = new Map(decks.map((d) => [d.name.toLowerCase(), d]));
    const existing = byName.get(name.toLowerCase());
    if (existing) return existing.id;
    const t = now();
    /** @type {WriteOp[]} */
    const ops = [];
    let id = 0;
    for (const n of [...ancestorNames(name).reverse(), name]) {
      if (byName.has(n.toLowerCase())) continue;
      id = nextId(t);
      const deck = { ...o.deck, id, name: n, configId: DEFAULT_CONFIG_ID, updatedAt: t };
      byName.set(n.toLowerCase(), deck);
      ops.push(put('decks', deck));
    }
    await undo.write([...ops, ...(o.ops ?? [])], `Create deck ${name}`);
    return id;
  }

  /**
   * Rename a deck; subdecks follow.
   * @param {number} id
   * @param {string} rawName
   */
  async function renameDeck(id, rawName) {
    const name = normalizeDeckName(rawName);
    if (!name) throw new Error('Deck name is empty');
    const decks = await listDecks();
    const deck = decks.find((d) => d.id === id);
    if (!deck) throw new Error('Deck not found');
    const clash = decks.find((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase());
    if (clash) throw new Error('A deck with this name already exists');
    const t = now();
    const old = deck.name;
    const ops = decks
      .filter((d) => d.name === old || d.name.startsWith(`${old}::`))
      .map((d) => put('decks', { ...d, name: name + d.name.slice(old.length), updatedAt: t }));
    // missing parents of the new name
    const names = new Set(decks.map((d) => d.name.toLowerCase()));
    for (const n of ancestorNames(name)) {
      if (!names.has(n.toLowerCase()))
        ops.push(
          put('decks', { id: nextId(t), name: n, configId: DEFAULT_CONFIG_ID, updatedAt: t }),
        );
    }
    await undo.write(ops, `Rename deck ${old}`);
  }

  /**
   * Delete a deck with its subdecks and their cards. Notes left without cards
   * are deleted too. Undoable.
   * @param {number} id
   */
  async function deleteDeck(id) {
    if (id === DEFAULT_DECK_ID) throw new Error('The Default deck cannot be deleted');
    const decks = await listDecks();
    const ids = new Set(subtreeIds(buildDeckTree(decks), id));
    /** @type {Card[]} */
    const cards = [];
    for (const d of ids)
      cards.push(.../** @type {Card[]} */ (await storage.query('cards', 'deckId', d)));
    const ops = [...[...ids].map((d) => del('decks', d)), ...cards.map((c) => del('cards', c.id))];
    // A note goes with the deck when none of its cards stays elsewhere. One read of
    // all cards: a per-note query scans the whole local cache each time (O(n²)).
    const removed = new Set(cards.map((c) => c.id));
    /** @type {Set<number>} */
    const kept = new Set();
    for (const c of /** @type {Card[]} */ (await storage.list('cards')))
      if (!removed.has(c.id)) kept.add(c.noteId);
    for (const noteId of new Set(cards.map((c) => c.noteId)))
      if (!kept.has(noteId)) ops.push(del('notes', noteId));
    await undo.write(ops, 'Delete deck');
    return { decks: ids.size, cards: cards.length };
  }

  /** @param {number} deckId */
  async function deckConfig(deckId) {
    const deck = /** @type {Deck | undefined} */ (await storage.get('decks', deckId));
    const cfg = /** @type {DeckConfig | undefined} */ (
      await storage.get('deckConfigs', deck?.configId ?? DEFAULT_CONFIG_ID)
    );
    return cfg ?? /** @type {DeckConfig} */ (await storage.get('deckConfigs', DEFAULT_CONFIG_ID));
  }

  /**
   * Update the preset used by a deck.
   * @param {number} deckId
   * @param {Partial<DeckConfig>} patch
   */
  async function updateDeckConfig(deckId, patch) {
    const cfg = await deckConfig(deckId);
    await undo.write(
      [put('deckConfigs', { ...cfg, ...patch, id: cfg.id, updatedAt: now() })],
      'Change deck options',
    );
  }

  /**
   * Update a preset by its id (every deck using it).
   * @param {number} configId
   * @param {Partial<DeckConfig>} patch
   */
  async function updatePreset(configId, patch) {
    const cfg = /** @type {DeckConfig | undefined} */ (await storage.get('deckConfigs', configId));
    if (!cfg) throw new Error('Unknown preset');
    await undo.write(
      [put('deckConfigs', { ...cfg, ...patch, id: cfg.id, updatedAt: now() })],
      'Change deck options',
    );
  }

  /** @param {number} configId */
  async function getPreset(configId) {
    return /** @type {DeckConfig | undefined} */ (await storage.get('deckConfigs', configId));
  }

  /**
   * Give a deck its own copy of its current preset.
   * @param {number} deckId
   */
  async function separatePreset(deckId) {
    const deck = /** @type {Deck} */ (await storage.get('decks', deckId));
    const cfg = await deckConfig(deckId);
    const t = now();
    const copy = { ...cfg, id: nextId(t), name: deck.name, updatedAt: t };
    await undo.write(
      [put('deckConfigs', copy), put('decks', { ...deck, configId: copy.id, updatedAt: t })],
      'Separate preset',
    );
    return copy.id;
  }

  /** @param {number} configId */
  async function presetUsage(configId) {
    return (await listDecks()).filter((d) => d.configId === configId).length;
  }

  /** All presets with the number of decks using each, Default first, then by name. */
  async function listPresets() {
    const [configs, decks] = await Promise.all([
      /** @type {Promise<DeckConfig[]>} */ (storage.list('deckConfigs')),
      listDecks(),
    ]);
    return configs
      .map((c) => ({ ...c, usage: decks.filter((d) => d.configId === c.id).length }))
      .sort(
        (a, b) =>
          Number(b.id === DEFAULT_CONFIG_ID) - Number(a.id === DEFAULT_CONFIG_ID) ||
          a.name.localeCompare(b.name),
      );
  }

  /**
   * Set the language studied in a deck and its subdecks; null follows the parent
   * deck, else Settings.studyLanguage. Undoable.
   * @param {number} deckId
   * @param {import('../core/lang/languages.js').StudyLanguage | null} language
   */
  async function setDeckLanguage(deckId, language) {
    const deck = /** @type {Deck | undefined} */ (await storage.get('decks', deckId));
    if (!deck) throw new Error('Deck not found');
    if ((deck.language ?? null) === language) return;
    /** @type {Deck} */
    const next = { ...deck, updatedAt: now() };
    if (language) next.language = language;
    else delete next.language;
    await undo.write([put('decks', next)], 'Change deck language');
  }

  /**
   * Let "Add with AI" add to a deck (any kind of note, or one kind), or not
   * (null). Undoable.
   * @param {number} deckId
   * @param {Deck['aiRole'] | null} role
   */
  async function setDeckAiRole(deckId, role) {
    const deck = /** @type {Deck | undefined} */ (await storage.get('decks', deckId));
    if (!deck) throw new Error('Deck not found');
    if ((deck.aiRole ?? null) === role) return;
    /** @type {Deck} */
    const next = { ...deck, updatedAt: now() };
    if (role) next.aiRole = role;
    else delete next.aiRole;
    await undo.write([put('decks', next)], 'Change Add with AI deck');
  }

  /**
   * Switch a deck to another preset.
   * @param {number} deckId
   * @param {number} configId
   */
  async function setDeckPreset(deckId, configId) {
    const deck = /** @type {Deck} */ (await storage.get('decks', deckId));
    if (!(await storage.get('deckConfigs', configId))) throw new Error('Unknown preset');
    if (deck.configId === configId) return;
    await undo.write([put('decks', { ...deck, configId, updatedAt: now() })], 'Change preset');
  }

  /**
   * A trimmed preset name that no other preset uses.
   * @param {string} name
   * @param {number} [exceptId]
   */
  async function presetName(name, exceptId) {
    const clean = name.trim();
    if (!clean) throw new Error('A preset needs a name');
    const configs = /** @type {DeckConfig[]} */ (await storage.list('deckConfigs'));
    if (configs.some((c) => c.id !== exceptId && c.name.toLowerCase() === clean.toLowerCase()))
      throw new Error(`A preset named "${clean}" already exists`);
    return clean;
  }

  /**
   * @param {number} configId
   * @param {string} name
   */
  async function renamePreset(configId, name) {
    const cfg = /** @type {DeckConfig | undefined} */ (await storage.get('deckConfigs', configId));
    if (!cfg) throw new Error('Unknown preset');
    const clean = await presetName(name, configId);
    if (clean === cfg.name) return;
    await undo.write(
      [put('deckConfigs', { ...cfg, name: clean, updatedAt: now() })],
      'Rename preset',
    );
  }

  /**
   * New preset with Anki's defaults, or a copy of another one (Anki "Clone").
   * @param {string} name
   * @param {number} [cloneFrom]
   * @returns {Promise<number>} the new preset's id
   */
  async function addPreset(name, cloneFrom) {
    const clean = await presetName(name);
    const t = now();
    const source =
      cloneFrom === undefined
        ? defaultDeckConfig(t)
        : /** @type {DeckConfig | undefined} */ (await storage.get('deckConfigs', cloneFrom));
    if (!source) throw new Error('Unknown preset');
    const id = nextId(t);
    await undo.write(
      [put('deckConfigs', { ...source, id, name: clean, updatedAt: t })],
      'Add preset',
    );
    return id;
  }

  /**
   * Delete a preset; decks using it go back to Default (as in Anki).
   * @param {number} configId
   * @returns {Promise<number>} decks moved to Default
   */
  async function deletePreset(configId) {
    if (configId === DEFAULT_CONFIG_ID) throw new Error('The Default preset cannot be deleted');
    const t = now();
    const moved = (await listDecks()).filter((d) => d.configId === configId);
    await undo.write(
      [
        del('deckConfigs', configId),
        ...moved.map((d) => put('decks', { ...d, configId: DEFAULT_CONFIG_ID, updatedAt: t })),
      ],
      'Delete preset',
    );
    return moved.length;
  }

  // ---------- note types ----------

  async function listNoteTypes() {
    return /** @type {NoteType[]} */ (await storage.list('noteTypes'));
  }

  /** @param {number} id */
  async function getNoteType(id) {
    return /** @type {NoteType | undefined} */ (await storage.get('noteTypes', id));
  }

  /**
   * Create a note type as a copy of an existing one.
   * @param {number} sourceId
   * @param {string} name
   */
  async function cloneNoteType(sourceId, name) {
    const src = await getNoteType(sourceId);
    if (!src) throw new Error('Note type not found');
    const t = now();
    const nt = {
      ...structuredClone(src),
      id: nextId(t),
      name,
      stockKind: /** @type {0} */ (0),
      updatedAt: t,
    };
    delete nt.anki;
    await undo.write([put('noteTypes', nt)], `Add note type ${name}`);
    return nt.id;
  }

  /**
   * Save a note type. Field renames/reorders/deletes must be described by
   * `fieldMap`: new field index -> old field index (or null for a new field),
   * so note contents follow. Cards are generated for templates that now render.
   * @param {NoteType} nt
   * @param {(number | null)[]} [fieldMap]
   */
  async function saveNoteType(nt, fieldMap) {
    const t = now();
    /** @type {WriteOp[]} */
    const ops = [put('noteTypes', { ...nt, updatedAt: t })];
    const notes = /** @type {Note[]} */ (await storage.query('notes', 'noteTypeId', nt.id));
    const byNote = await cardsByNote();
    for (const note of notes) {
      const fields = fieldMap
        ? fieldMap.map((old) => (old === null ? '' : (note.fields[old] ?? '')))
        : note.fields;
      if (fieldMap)
        ops.push(put('notes', { ...note, fields, mod: Math.floor(t / 1000), updatedAt: t }));
      const cards = byNote.get(note.id) ?? [];
      const { toAdd } = diffCards(
        nt,
        fields,
        note.tags,
        cards.map((c) => c.ord),
      );
      const deckId = cards[0]?.deckId ?? DEFAULT_DECK_ID;
      for (const ord of toAdd) ops.push(put('cards', makeCard(note.id, deckId, ord, t)));
    }
    await undo.write(ops, `Save note type ${nt.name}`);
  }

  /**
   * Toggle a field's sticky flag (editor pin). Not part of undo history.
   * @param {number} noteTypeId
   * @param {number} fieldIndex
   * @param {boolean} sticky
   */
  async function setFieldSticky(noteTypeId, fieldIndex, sticky) {
    const nt = await getNoteType(noteTypeId);
    if (!nt) return;
    const fields = nt.fields.map((f, i) => (i === fieldIndex ? { ...f, sticky } : f));
    await storage.write([put('noteTypes', { ...nt, fields, updatedAt: now() })]);
  }

  /** @param {number} id */
  async function deleteNoteType(id) {
    const notes = await storage.query('notes', 'noteTypeId', id);
    if (notes.length) throw new Error('This note type is used by notes');
    const types = await listNoteTypes();
    if (types.length <= 1) throw new Error('At least one note type is required');
    await undo.write([del('noteTypes', id)], 'Delete note type');
  }

  /**
   * Delete unused copies of identical note types (housekeeping after a full sync,
   * so notes on other devices are known). Returns the number deleted.
   */
  async function removeDuplicateNoteTypes() {
    const [types, notes] = await Promise.all([listNoteTypes(), storage.list('notes')]);
    const used = new Set(/** @type {Note[]} */ (notes).map((n) => n.noteTypeId));
    const ids = duplicateNoteTypeIds(types, used);
    if (ids.length) await storage.write(ids.map((id) => del('noteTypes', id)));
    return ids.length;
  }

  // ---------- notes & cards ----------

  /**
   * @param {number} noteId
   * @param {number} deckId
   * @param {number} ord
   * @param {number} t real ms
   * @returns {Card}
   */
  function makeCard(noteId, deckId, ord, t) {
    return {
      id: nextId(t),
      noteId,
      deckId,
      ord,
      // a new card's due is not used for scheduling; new cards are ordered by position
      ...newCardState(t),
      position: nextPosition++,
      suspended: false,
      buriedDay: null,
      flag: 0,
      revlog: [],
      ankiData: null,
      updatedAt: t,
    };
  }

  /**
   * Add a note and its cards. Returns null when no card would be generated.
   * @param {{deckId: number, noteTypeId: number, fields: string[], tags: string[]}} input
   */
  async function addNote({ deckId, noteTypeId, fields, tags }) {
    const nt = await getNoteType(noteTypeId);
    if (!nt) throw new Error('Note type not found');
    const normTags = normalizeTags(tags);
    const ords = requiredOrds(nt, fields, normTags);
    if (ords.length === 0) return null;
    const t = now();
    const note = {
      id: nextId(t),
      guid: newGuid(),
      noteTypeId,
      fields,
      tags: normTags,
      mod: Math.floor(t / 1000),
      updatedAt: t,
    };
    const cards = ords.map((ord) => makeCard(note.id, deckId, ord, t));
    // a note type that waits (Production after Recognition): pair by the first field
    const wait = nt.waitFor ? await pairedCard(nt.waitFor.noteTypeId, fields[0]) : null;
    if (wait && nt.waitFor)
      for (const c of cards) c.waitFor = { card: wait, days: nt.waitFor.days };
    await undo.write([put('notes', note), ...cards.map((c) => put('cards', c))], 'Add note');
    await updateSettings({ lastDeckId: deckId });
    return { noteId: note.id, cardCount: cards.length };
  }

  /**
   * First card of the note of a note type whose first field equals `first`
   * (markup ignored), for a note type that waits for its pair.
   * @param {number} noteTypeId
   * @param {string} first
   */
  async function pairedCard(noteTypeId, first) {
    const key = stripHtml(first ?? '').trim();
    if (!key) return null;
    const notes = /** @type {Note[]} */ (await storage.query('notes', 'noteTypeId', noteTypeId));
    const match = notes.find((n) => stripHtml(n.fields[0] ?? '').trim() === key);
    if (!match) return null;
    const cards = await cardsOfNote(match.id);
    return cards.sort((a, b) => a.ord - b.ord)[0]?.id ?? null;
  }

  /**
   * Make the existing new cards of a note type wait for their pair, as the note
   * type's waitFor says (for notes added before it was set). Pairs by the first
   * field; when several notes match, the one with the same second field and in
   * the same deck wins. Cards already studied are left alone. Undoable.
   * @param {number} noteTypeId
   * @returns {Promise<{linked: number, unpaired: number, unpairedNotes: string[]}>}
   */
  async function applyWaitToExisting(noteTypeId) {
    const nt = await getNoteType(noteTypeId);
    if (!nt?.waitFor) throw new Error('The note type does not wait for another one');
    const { days, noteTypeId: pairType } = nt.waitFor;
    const [notes, pairs, byNote] = await Promise.all([
      /** @type {Promise<Note[]>} */ (storage.query('notes', 'noteTypeId', noteTypeId)),
      /** @type {Promise<Note[]>} */ (storage.query('notes', 'noteTypeId', pairType)),
      cardsByNote(),
    ]);
    const text = (/** @type {string | undefined} */ v) => stripHtml(v ?? '').trim();
    /** @type {Map<string, Note[]>} */
    const byFirst = new Map();
    for (const p of pairs) {
      const k = text(p.fields[0]);
      if (k) byFirst.set(k, [...(byFirst.get(k) ?? []), p]);
    }
    const t = now();
    /** @type {WriteOp[]} */
    const ops = [];
    /** first fields of the notes without a pair */
    /** @type {string[]} */
    const unpairedNotes = [];
    for (const note of notes) {
      const fresh = (byNote.get(note.id) ?? []).filter((c) => c.state === 0);
      if (!fresh.length) continue;
      const candidates = byFirst.get(text(note.fields[0])) ?? [];
      const deckId = fresh[0].deckId;
      const score = (/** @type {Note} */ p) =>
        (text(p.fields[1]) === text(note.fields[1]) ? 2 : 0) +
        ((byNote.get(p.id) ?? []).some((c) => c.deckId === deckId) ? 1 : 0);
      const pair = [...candidates].sort((a, b) => score(b) - score(a))[0];
      const pairCard = pair && (byNote.get(pair.id) ?? []).sort((a, b) => a.ord - b.ord)[0];
      if (!pairCard) {
        unpairedNotes.push(text(note.fields[0]));
        continue;
      }
      for (const c of fresh)
        ops.push(put('cards', { ...c, waitFor: { card: pairCard.id, days }, updatedAt: t }));
    }
    // one undoable step; storage splits it into batches
    if (ops.length) await undo.write(ops, 'Link waits');
    return { linked: ops.length, unpaired: unpairedNotes.length, unpairedNotes };
  }

  /**
   * Change how long waiting cards wait (days after their pair was first
   * studied); 0 lets them come at once. Undoable.
   * @param {number[]} cardIds
   * @param {number} days
   */
  async function setWaitDays(cardIds, days) {
    const t = now();
    const cards = /** @type {Card[]} */ (await storage.getMany('cards', cardIds)).filter(
      (c) => c?.waitFor,
    );
    const ops = cards.map((c) => {
      /** @type {Card} */
      const next = { ...c, updatedAt: t };
      if (days > 0) next.waitFor = { card: /** @type {any} */ (c.waitFor).card, days };
      else delete next.waitFor;
      return put('cards', next);
    });
    if (ops.length) await undo.write(ops, 'Change wait');
    return ops.length;
  }

  /**
   * Add several notes as one undoable step, each card at a given new-card
   * position (ties are ordered by card id, so a card at its neighbour's position
   * comes right after it). `waitFor` makes the cards of a note wait until the
   * first card of an earlier note in the group has been studied for `days`
   * (an AI-added Production card after its Recognition card).
   * @param {Array<{deckId: number, noteTypeId: number, fields: string[], tags: string[], position?: number, waitFor?: {index: number, days: number}}>} items
   * @param {{source?: 'ai'}} [o]  mark the notes as made by "Add with AI"
   * @returns {Promise<Array<{noteId: number, cardIds: number[]}>>}
   */
  async function addNoteGroup(items, o = {}) {
    const t = now();
    /** @type {WriteOp[]} */
    const ops = [];
    /** @type {Array<{noteId: number, cardIds: number[]}>} */
    const out = [];
    for (const item of items) {
      const nt = await getNoteType(item.noteTypeId);
      if (!nt) throw new Error('Note type not found');
      const tags = normalizeTags(item.tags);
      const ords = requiredOrds(nt, item.fields, tags);
      if (ords.length === 0) throw new Error('The note would have no cards');
      const note = {
        id: nextId(t),
        guid: newGuid(),
        noteTypeId: item.noteTypeId,
        fields: item.fields,
        tags,
        mod: Math.floor(t / 1000),
        updatedAt: t,
        ...(o.source ? { source: o.source } : {}),
      };
      const waitFor = item.waitFor ? out[item.waitFor.index]?.cardIds[0] : undefined;
      const cards = ords.map((ord) => {
        const card = makeCard(note.id, item.deckId, ord, t);
        if (item.position !== undefined) card.position = item.position;
        if (waitFor !== undefined && item.waitFor)
          card.waitFor = { card: waitFor, days: item.waitFor.days };
        return card;
      });
      ops.push(put('notes', note), ...cards.map((c) => put('cards', c)));
      out.push({ noteId: note.id, cardIds: cards.map((c) => c.id) });
    }
    await undo.write(ops, 'Add note');
    return out;
  }

  /** @param {number} id */
  async function getNote(id) {
    return /** @type {Note | undefined} */ (await storage.get('notes', id));
  }

  /**
   * All cards grouped by note, from one read. Bulk operations use it: a query per
   * note scans the whole local cache each time.
   */
  async function cardsByNote() {
    /** @type {Map<number, Card[]>} */
    const out = new Map();
    for (const c of /** @type {Card[]} */ (await storage.list('cards'))) {
      const list = out.get(c.noteId);
      if (list) list.push(c);
      else out.set(c.noteId, [c]);
    }
    return out;
  }

  /** @param {number} noteId */
  async function cardsOfNote(noteId) {
    return /** @type {Card[]} */ (await storage.query('cards', 'noteId', noteId));
  }

  /**
   * Update note fields/tags. New cards are generated; cards that became empty
   * are reported (not deleted), like Anki.
   * @param {number} noteId
   * @param {{fields?: string[], tags?: string[]}} patch
   */
  async function updateNote(noteId, patch) {
    const note = await getNote(noteId);
    if (!note) throw new Error('Note not found');
    const nt = /** @type {NoteType} */ (await getNoteType(note.noteTypeId));
    const t = now();
    const updated = {
      ...note,
      fields: patch.fields ?? note.fields,
      tags: patch.tags ? normalizeTags(patch.tags) : note.tags,
      mod: Math.floor(t / 1000),
      updatedAt: t,
    };
    const cards = await cardsOfNote(noteId);
    const { toAdd, nowEmpty } = diffCards(
      nt,
      updated.fields,
      updated.tags,
      cards.map((c) => c.ord),
    );
    const deckId = cards[0]?.deckId ?? DEFAULT_DECK_ID;
    const newCards = toAdd.map((ord) => makeCard(noteId, deckId, ord, t));
    await undo.write([put('notes', updated), ...newCards.map((c) => put('cards', c))], 'Edit note');
    return { added: newCards.length, nowEmpty };
  }

  /** @param {number[]} noteIds */
  async function deleteNotes(noteIds) {
    /** @type {WriteOp[]} */
    const ops = [];
    const byNote = noteIds.length > 1 ? await cardsByNote() : null;
    for (const id of noteIds) {
      ops.push(del('notes', id));
      for (const c of byNote ? (byNote.get(id) ?? []) : await cardsOfNote(id))
        ops.push(del('cards', c.id));
    }
    await undo.write(ops, noteIds.length === 1 ? 'Delete note' : `Delete ${noteIds.length} notes`);
  }

  /**
   * Notes of the same type whose first field matches (HTML stripped, trimmed).
   * @param {number} noteTypeId
   * @param {string} firstField
   * @param {number} [excludeId]
   */
  async function findDuplicates(noteTypeId, firstField, excludeId) {
    const key = stripHtml(firstField).trim();
    if (!key) return [];
    const notes = /** @type {Note[]} */ (await storage.query('notes', 'noteTypeId', noteTypeId));
    return notes.filter((n) => n.id !== excludeId && stripHtml(n.fields[0] ?? '').trim() === key);
  }

  /**
   * Apply a change to cards and save with undo.
   * @param {number[]} cardIds
   * @param {(c: Card, ctx: {t: number, study: number, today: number}) => Card} fn
   * @param {string} label
   */
  async function updateCards(cardIds, fn, label) {
    const { freezePeriods } = await getSettings();
    const t = now();
    const study = studyTime(t, freezePeriods);
    const today = dayNumber(study);
    const cards = /** @type {(Card | undefined)[]} */ (await storage.getMany('cards', cardIds));
    const ops = cards
      .filter((x) => x !== undefined)
      .map((x) => put('cards', { ...fn(x, { t, study, today }), updatedAt: t }));
    await undo.write(ops, label);
  }

  /** @param {number[]} ids @param {boolean} suspended */
  const setSuspended = (ids, suspended) =>
    updateCards(ids, (c) => ({ ...c, suspended }), suspended ? 'Suspend' : 'Unsuspend');
  /** @param {number[]} ids */
  const buryCards = (ids) =>
    updateCards(ids, (c, { today }) => ({ ...c, buriedDay: today }), 'Bury');
  /** @param {number[]} ids */
  const unburyCards = (ids) => updateCards(ids, (c) => ({ ...c, buriedDay: null }), 'Unbury');
  /** @param {number[]} ids @param {0 | 1 | 2 | 3 | 4} flag */
  const setFlag = (ids, flag) => updateCards(ids, (c) => ({ ...c, flag }), 'Flag');
  /** @param {number[]} ids @param {number} deckId */
  const moveCards = (ids, deckId) => updateCards(ids, (c) => ({ ...c, deckId }), 'Change deck');

  /**
   * Reset cards to new. A manual revlog entry keeps the revlog the source of truth.
   * @param {number[]} ids
   */
  /**
   * Reset cards to new (Anki "Forget"), see core/sched/forget.js.
   * @param {number[]} ids
   * @param {{restorePosition?: boolean, resetCounts?: boolean}} [opts]  Anki defaults: true / false
   */
  async function resetCards(ids, { restorePosition = true, resetCounts = false } = {}) {
    await updateCards(
      ids,
      (card, { t, study }) => {
        const res = forgetCard(card, {
          t,
          study,
          nextPosition,
          restorePosition,
          resetCounts,
        });
        if (res.usedNextPosition) nextPosition++;
        return res.card;
      },
      'Reset progress',
    );
  }

  /**
   * Move new cards to a place in their deck's new-card queue (1 = next), in their
   * current order (core/sched/new-place.js). Studied and suspended cards are skipped.
   * @param {number[]} ids
   * @param {number} place
   * @returns {Promise<number>} cards whose position changed
   */
  async function moveNewCards(ids, place) {
    const t = now();
    const all = /** @type {Card[]} */ (await storage.list('cards'));
    const changed = moveToPlace(all, new Set(ids), place);
    for (const c of changed) if (c.position >= nextPosition) nextPosition = c.position + 1;
    if (changed.length)
      await undo.write(
        changed.map((c) => put('cards', { ...c, updatedAt: t })),
        'Reposition',
      );
    return changed.length;
  }

  /**
   * Add or remove tags on notes.
   * @param {number[]} noteIds
   * @param {string[]} add
   * @param {string[]} remove
   */
  async function changeTags(noteIds, add, remove) {
    const t = now();
    const rm = new Set(remove.map((x) => x.toLowerCase()));
    const notes = /** @type {(Note | undefined)[]} */ (await storage.getMany('notes', noteIds));
    const ops = notes
      .filter((n) => n !== undefined)
      .map((n) =>
        put('notes', {
          ...n,
          tags: normalizeTags([...n.tags.filter((x) => !rm.has(x.toLowerCase())), ...add]),
          mod: Math.floor(t / 1000),
          updatedAt: t,
        }),
      );
    await undo.write(ops, 'Change tags');
  }

  /** All tags used by notes, sorted. */
  async function allTags() {
    const set = new Set();
    for (const n of /** @type {Note[]} */ (await storage.list('notes')))
      for (const tag of n.tags) set.add(tag);
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  /** Everything the Library and study screens need, loaded in one go. */
  async function snapshot() {
    const [decks, noteTypes, notes, cards, configs] = await Promise.all([
      listDecks(),
      listNoteTypes(),
      /** @type {Promise<Note[]>} */ (storage.list('notes')),
      /** @type {Promise<Card[]>} */ (storage.list('cards')),
      /** @type {Promise<DeckConfig[]>} */ (storage.list('deckConfigs')),
    ]);
    return { decks, noteTypes, notes, cards, configs };
  }

  /**
   * Scheduling context of the whole collection now, as the deck list counts it
   * (deck limits, catch-up, the recovery plan's cap).
   * @param {Awaited<ReturnType<typeof snapshot>>} [snap]  already read
   * @returns {Promise<import('../core/sched/queue.js').SchedContext>}
   */
  async function schedContext(snap) {
    const [s, rec] = await Promise.all([getSettings(), recoveryInfo()]);
    snap ??= await snapshot();
    const tree = buildDeckTree(snap.decks);
    const configById = new Map(snap.configs.map((c) => [c.id, c]));
    const t = now();
    return {
      cards: snap.cards,
      tree,
      configFor: (id) =>
        /** @type {DeckConfig} */ (
          configById.get(tree.byId.get(id)?.configId ?? DEFAULT_CONFIG_ID) ??
            configById.get(DEFAULT_CONFIG_ID)
        ),
      clock: clockAt(t, s.freezePeriods),
      periods: s.freezePeriods,
      catchUp: inCatchUp(s.freezePeriods, t, s.catchUpDays),
      recovery: rec.active && { reviewsLeft: rec.active.left },
    };
  }

  /** Cards left today in the whole collection (the deck list's totals). */
  /** @param {Awaited<ReturnType<typeof snapshot>>} [snap]  already read */
  async function totalCounts(snap) {
    return totalCountsOf(await schedContext(snap));
  }

  /**
   * The first deck (deck list order) with cards to study, outside the given
   * deck and its subdecks, for "next deck" at the end of a session.
   * @param {number} doneDeckId
   * @returns {Promise<{id: number, name: string, counts: {new: number, learn: number, review: number}} | null>}
   */
  async function nextDeckToStudy(doneDeckId) {
    const ctx = await schedContext();
    const { tree } = ctx;
    const counts = deckCounts(ctx);
    const done = new Set(subtreeIds(tree, doneDeckId));
    /** @type {number[]} */
    const order = [];
    /** @param {number} id */
    const walk = (id) => {
      order.push(id);
      for (const k of tree.children.get(id) ?? []) walk(k);
    };
    for (const r of tree.roots) walk(r);
    for (const id of order) {
      if (done.has(id)) continue;
      const c = counts.get(id);
      if (c && c.new + c.learn + c.review > 0)
        return { id, name: /** @type {Deck} */ (tree.byId.get(id)).name, counts: c };
    }
    return null;
  }

  /** Dev only: wipe local data. */
  async function resetLocalData() {
    await storage.clear();
    undo.clear();
  }

  return {
    storage,
    undo,
    now,
    nextId,
    getSettings,
    updateSettings,
    ensureTimeZone,
    clock,
    freezeInfo,
    freezeNow,
    recoveryInfo,
    totalCounts,
    nextDeckToStudy,
    startRecovery,
    endRecovery,
    unfreezeNow,
    freezeAwaySince,
    listDecks,
    createDeck,
    renameDeck,
    deleteDeck,
    deckConfig,
    updateDeckConfig,
    separatePreset,
    presetUsage,
    listPresets,
    setDeckPreset,
    setDeckLanguage,
    setDeckAiRole,
    deletePreset,
    renamePreset,
    setWaitDays,
    applyWaitToExisting,
    updatePreset,
    getPreset,
    addPreset,
    listNoteTypes,
    getNoteType,
    cloneNoteType,
    saveNoteType,
    setFieldSticky,
    deleteNoteType,
    removeDuplicateNoteTypes,
    afterFirstSync,
    addNote,
    addNoteGroup,
    getNote,
    cardsOfNote,
    updateNote,
    deleteNotes,
    findDuplicates,
    setSuspended,
    buryCards,
    unburyCards,
    setFlag,
    moveCards,
    resetCards,
    moveNewCards,
    changeTags,
    allTags,
    snapshot,
    resetLocalData,
  };
}

/** @typedef {Awaited<ReturnType<typeof createCollection>>} CollectionService */
