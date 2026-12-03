/**
 * Practice deck for a new user (first run, no decks of their own): three
 * cards about the app itself, in the interface language, so the guides have
 * a deck, a card and an answer to show. Its own preset has no learning steps,
 * so Good ends a card and the session reaches "done" quickly; on that screen
 * the deck and its preset are deleted (Study calls `finishTutorial`).
 * Made once per device (`pref:tutorial`).
 */
import { readPref, writePref } from './dom.js';
import { strings } from '../strings/index.js';
import { DEFAULT_DECK_ID } from '../core/model/defaults.js';

/** @typedef {{made: boolean, deckId?: number, presetId?: number}} TutorialPref */

const PREF = 'tutorial';

/** @returns {TutorialPref} */
const state = () => readPref(PREF, { made: false });

/**
 * A new user: the practice deck was never made on this device and the
 * collection has no deck besides Default (an existing user is remembered).
 * @param {import('../services/collection.js').CollectionService} col
 */
export async function isNewUser(col) {
  if (state().made) return false;
  const decks = await col.listDecks();
  if (!decks.some((d) => d.id !== DEFAULT_DECK_ID)) return true;
  writePref(PREF, { made: true }); // an existing user: never
  return false;
}

/**
 * Creates the practice deck when this device has not made one yet and the
 * collection has no deck besides Default.
 * @param {import('../services/collection.js').CollectionService} col
 * @returns {Promise<boolean>}  true when the deck was created now
 */
export async function ensureTutorialDeck(col) {
  if (!(await isNewUser(col))) return false;
  const basic = (await col.listNoteTypes()).find((nt) => nt.stockKind === 1);
  if (!basic) return false;
  const t = strings.guide.tutorial;
  const presetId = await col.addPreset(t.preset);
  await col.updatePreset(presetId, { learningSteps: [], relearningSteps: [], newPerDay: 10 });
  const deckId = await col.createDeck(t.deck);
  await col.setDeckPreset(deckId, presetId);
  for (const [front, back] of t.cards)
    await col.addNote({ deckId, noteTypeId: basic.id, fields: [front, back], tags: [] });
  writePref(PREF, { made: true, deckId, presetId });
  return true;
}

/** @param {number} deckId */
export const isTutorialDeck = (deckId) => state().deckId === deckId;

/** The practice deck waiting to be studied, if any. */
export const tutorialDeckId = () => state().deckId;

/**
 * The practice deck is done: it goes, with its preset.
 * @param {import('../services/collection.js').CollectionService} col
 */
export async function finishTutorial(col) {
  const { deckId, presetId } = state();
  writePref(PREF, { made: true });
  if (deckId === undefined) return;
  if ((await col.listDecks()).some((d) => d.id === deckId)) await col.deleteDeck(deckId);
  if (presetId !== undefined && (await col.getPreset(presetId))) await col.deletePreset(presetId);
}
