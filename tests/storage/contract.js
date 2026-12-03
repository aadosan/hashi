/**
 * Storage contract tests. Every Storage implementation must pass these.
 * Usage: runStorageContract('idb', () => createIdbStorage(uniqueName())).
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';

/**
 * @param {string} name
 * @param {() => Promise<import('../../src/storage/interface.js').Storage>} factory
 * @param {{clear?: boolean}} [features]  clear: false when clear() ends the instance
 */
export function runStorageContract(name, factory, features = {}) {
  describe(`Storage contract: ${name}`, () => {
    /** @type {import('../../src/storage/interface.js').Storage} */
    let s;
    beforeEach(async () => {
      s = await factory();
    });
    afterEach(() => s.close());

    it('puts, gets and lists documents', async () => {
      await s.write([
        { type: 'put', collection: 'decks', doc: { id: 1, name: 'A' } },
        { type: 'put', collection: 'decks', doc: { id: 2, name: 'B' } },
      ]);
      expect(await s.get('decks', 1)).toEqual({ id: 1, name: 'A' });
      expect(await s.get('decks', 3)).toBeUndefined();
      expect((await s.list('decks')).map((d) => d.id).sort()).toEqual([1, 2]);
      expect(await s.getMany('decks', [2, 9])).toEqual([{ id: 2, name: 'B' }, undefined]);
    });

    it('replaces on put and deletes', async () => {
      await s.write([
        {
          type: 'put',
          collection: 'notes',
          doc: { id: 1, noteTypeId: 5, guid: 'a', fields: ['x'] },
        },
      ]);
      await s.write([
        {
          type: 'put',
          collection: 'notes',
          doc: { id: 1, noteTypeId: 5, guid: 'a', fields: ['y'] },
        },
      ]);
      expect((await s.get('notes', 1)).fields).toEqual(['y']);
      await s.write([{ type: 'delete', collection: 'notes', id: 1 }]);
      expect(await s.get('notes', 1)).toBeUndefined();
    });

    it('queries indexed fields', async () => {
      await s.write([
        { type: 'put', collection: 'cards', doc: { id: 1, deckId: 10, noteId: 100 } },
        { type: 'put', collection: 'cards', doc: { id: 2, deckId: 10, noteId: 101 } },
        { type: 'put', collection: 'cards', doc: { id: 3, deckId: 11, noteId: 100 } },
      ]);
      expect((await s.query('cards', 'deckId', 10)).map((c) => c.id).sort()).toEqual([1, 2]);
      expect((await s.query('cards', 'noteId', 100)).map((c) => c.id).sort()).toEqual([1, 3]);
      await expect(s.query('cards', 'flag', 1)).rejects.toThrow(/No index/);
    });

    it('writes across collections atomically', async () => {
      await s.write([
        { type: 'put', collection: 'notes', doc: { id: 7, noteTypeId: 1, guid: 'g' } },
        { type: 'put', collection: 'cards', doc: { id: 8, deckId: 1, noteId: 7 } },
      ]);
      expect(await s.get('notes', 7)).toBeDefined();
      expect(await s.get('cards', 8)).toBeDefined();
      // an invalid doc (missing key) aborts the whole batch
      await expect(
        s.write([
          { type: 'put', collection: 'cards', doc: { id: 9, deckId: 1, noteId: 7 } },
          { type: 'put', collection: 'cards', doc: /** @type {any} */ ({ deckId: 1 }) },
        ]),
      ).rejects.toBeTruthy();
      expect(await s.get('cards', 9)).toBeUndefined();
    });

    it('stores settings under a string id and keeps nested data', async () => {
      const doc = { id: 'main', freezePeriods: [{ start: 1, end: null }], catchUpDays: 7 };
      await s.write([{ type: 'put', collection: 'settings', doc }]);
      expect(await s.get('settings', 'main')).toEqual(doc);
    });

    it.skipIf(features.clear === false)('clears everything', async () => {
      await s.write([
        { type: 'put', collection: 'decks', doc: { id: 1 } },
        { type: 'put', collection: 'settings', doc: { id: 'main' } },
      ]);
      await s.clear();
      expect(await s.list('decks')).toEqual([]);
      expect(await s.get('settings', 'main')).toBeUndefined();
    });
  });
}
