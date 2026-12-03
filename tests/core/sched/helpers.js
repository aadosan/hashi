import { defaultDeckConfig } from '../../../src/core/model/defaults.js';
import { buildDeckTree } from '../../../src/core/model/decks.js';
import { newCardState } from '../../../src/core/sched/fsrs.js';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const MIN = 60_000;

/** Local-time timestamp. Month is 1-based for readability. */
export const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

export const config = defaultDeckConfig(0);

let nextId = 1;

/**
 * @param {Partial<import('../../../src/core/model/types.js').Card>} over
 * @returns {import('../../../src/core/model/types.js').Card}
 */
export function makeCard(over = {}) {
  const id = over.id ?? nextId++;
  return {
    id,
    noteId: id,
    deckId: 1,
    ord: 0,
    ...newCardState(0),
    position: id,
    suspended: false,
    buriedDay: null,
    flag: 0,
    revlog: [],
    ankiData: null,
    updatedAt: 0,
    ...over,
  };
}

/** A review card due at `due` (study ms). */
export function reviewCard(due, over = {}) {
  return makeCard({
    state: 2,
    due,
    stability: 10,
    difficulty: 5,
    scheduledDays: 10,
    reps: 3,
    lastReview: due - 10 * DAY,
    ...over,
  });
}

export function deckTree(decks = [{ id: 1, name: 'Default', configId: 1, updatedAt: 0 }]) {
  return buildDeckTree(decks);
}
