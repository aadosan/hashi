// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createStudySession } from '../../src/services/study.js';
import {
  ensureTutorialDeck,
  finishTutorial,
  isTutorialDeck,
  tutorialDeckId,
} from '../../src/ui/tutorial.js';
import { at } from '../core/sched/helpers.js';

let n = 0;
const now = () => at(2026, 7, 1, 10);

beforeEach(() => localStorage.clear());

describe('practice deck', () => {
  it('is made for a new user, ends after one Good per card and is removed', async () => {
    const col = await createCollection(await createIdbStorage(`tut-${n++}`), { now });
    expect(await ensureTutorialDeck(col)).toBe(true);
    expect(await ensureTutorialDeck(col)).toBe(false); // once
    const id = /** @type {number} */ (tutorialDeckId());
    expect(isTutorialDeck(id)).toBe(true);
    const deck = (await col.listDecks()).find((d) => d.id === id);
    expect(deck?.name).toBe('Practice');

    const session = await createStudySession(col, id);
    let cur = await session.current();
    expect(cur.counts.new).toBe(3);
    for (let i = 0; i < 3; i++) {
      await session.answer(/** @type {any} */ (cur.card), 3, 2000);
      cur = await session.current();
    }
    // no learning steps: three answers and the session is done
    expect(cur.card).toBeFalsy();

    const presetId = deck?.configId;
    await finishTutorial(col);
    expect((await col.listDecks()).some((d) => d.id === id)).toBe(false);
    expect(await col.getPreset(/** @type {number} */ (presetId))).toBeUndefined();
    expect(tutorialDeckId()).toBeUndefined();
    expect(await ensureTutorialDeck(col)).toBe(false);
  });

  it('is not made when the account already has decks', async () => {
    const col = await createCollection(await createIdbStorage(`tut-${n++}`), { now });
    await col.createDeck('Japanese');
    expect(await ensureTutorialDeck(col)).toBe(false);
    expect((await col.listDecks()).map((d) => d.name).sort()).toEqual(['Default', 'Japanese']);
  });
});
