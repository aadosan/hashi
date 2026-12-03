/**
 * Storage interface. All data access goes through an object implementing this
 * contract (SPEC §16). Implementations: idb/idb-storage.js (M1),
 * firestore/firestore-storage.js (M3). The same contract tests run on each.
 *
 * Documents are plain objects with an `id` (number, or "main" for settings).
 * Collections map 1:1 to Firestore collections under users/{uid}/.
 */

/**
 * @typedef {'decks' | 'deckConfigs' | 'noteTypes' | 'notes' | 'cards' | 'settings' | 'aiCache'} Collection
 */

/**
 * Indexed fields that `query` supports.
 * @type {Record<string, string[]>}
 */
export const INDEXES = {
  cards: ['deckId', 'noteId'],
  notes: ['noteTypeId', 'guid'],
};

export const COLLECTIONS = /** @type {Collection[]} */ ([
  'decks',
  'deckConfigs',
  'noteTypes',
  'notes',
  'cards',
  'settings',
  'aiCache',
]);

/**
 * `revlogRemove` (cards only): revlog entries to remove. Needed where revlogs merge
 * across devices (Firestore arrayUnion), so an undone answer does not come back.
 * @typedef {{type: 'put', collection: Collection, doc: {id: number | string} & Record<string, any>, revlogRemove?: any[]}
 *   | {type: 'delete', collection: Collection, id: number | string}} WriteOp
 */

/**
 * @typedef {object} Storage
 * @property {<T>(collection: Collection, id: number | string) => Promise<T | undefined>} get
 * @property {<T>(collection: Collection, ids: (number | string)[]) => Promise<(T | undefined)[]>} getMany
 * @property {<T>(collection: Collection) => Promise<T[]>} list
 * @property {<T>(collection: Collection, field: string, value: number | string) => Promise<T[]>} query
 *   Equality query on an indexed field (see INDEXES).
 * @property {(ops: WriteOp[]) => Promise<void>} write  Applies all ops atomically.
 * @property {() => Promise<void>} clear  Deletes all local data (dev reset).
 * @property {() => void} close
 */

export {};
