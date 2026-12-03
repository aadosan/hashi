/**
 * Firestore storage on the emulator: storage contract, security rules, incremental
 * pull, soft deletes, and the two-device conflict replay (SPEC §3, §9.1, M3).
 */
import { describe, expect, it, afterEach } from 'vitest';
import {
  doc,
  getDoc,
  setDoc,
  disableNetwork,
  enableNetwork,
  serverTimestamp,
} from 'firebase/firestore';
import { runStorageContract } from '../storage/contract.js';
import { client, uniqueUid } from './helpers.js';
import { memoryKeyValue, OutdatedError } from '../../src/storage/firestore/firestore-storage.js';
import { reconcileCards } from '../../src/services/sync.js';
import { answerCard } from '../../src/core/sched/fsrs.js';
import { replayRevlog } from '../../src/core/sched/replay.js';
import { defaultDeckConfig } from '../../src/core/model/defaults.js';
import { makeCard, DAY } from '../core/sched/helpers.js';

/** @type {(() => Promise<void>)[]} */
const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await /** @type {any} */ (cleanups.pop())();
});

/**
 * Two clients with the same uid are two devices of one user.
 * @param {string} [uid]
 * @param {Parameters<typeof client>[1]} [opts]
 */
async function newClient(uid = uniqueUid(), opts = {}) {
  const c = await client(uid, opts);
  cleanups.push(() => c.dispose());
  return c;
}

runStorageContract(
  'Firestore (emulator)',
  async () => {
    const c = await client(uniqueUid());
    return { ...c.storage, close: () => void c.dispose() };
  },
  { clear: false }, // clear() terminates the instance (local cache wipe), covered below
);

describe('large writes', () => {
  it('splits a write above 500 operations into several batches', async () => {
    const a = await newClient();
    const ops = Array.from({ length: 1200 }, (_, i) => ({
      type: /** @type {const} */ ('put'),
      collection: /** @type {const} */ ('notes'),
      doc: { id: i + 1, fields: [`n${i}`], updatedAt: 1 },
    }));
    await a.storage.write(ops);
    await a.storage.flush();
    expect(a.storage.status().pending).toBe(0);
    // a second device sees every document on the server
    const b = await newClient(a.uid);
    await b.storage.pull();
    expect(await b.storage.list('notes')).toHaveLength(1200);
    // deleting them all (one undoable write) also goes through
    await a.storage.write(
      ops.map((op) => ({ type: 'delete', collection: 'notes', id: op.doc.id })),
    );
    await a.storage.flush();
    await b.storage.pull();
    expect(await b.storage.list('notes')).toHaveLength(0);
  });
});

describe('security rules', () => {
  it('only the owner can read and write', async () => {
    const a = await newClient();
    const b = await newClient();
    await a.storage.write([
      { type: 'put', collection: 'decks', doc: { id: 1, name: 'A', updatedAt: 1 } },
    ]);
    await a.storage.flush();
    await expect(getDoc(doc(b.db, 'users', a.uid, 'decks', '1'))).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(setDoc(doc(b.db, 'users', a.uid, 'decks', '2'), { id: 2 })).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('rejects an update with an older updatedAt (last write wins), except for cards', async () => {
    const a = await newClient();
    const ref = doc(a.db, 'users', a.uid, 'notes', '7');
    await setDoc(ref, { id: 7, fields: ['new'], updatedAt: 200 });
    await expect(setDoc(ref, { id: 7, fields: ['stale'], updatedAt: 100 })).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await setDoc(ref, { id: 7, fields: ['newer'], updatedAt: 300 });
    const cardRef = doc(a.db, 'users', a.uid, 'cards', '8');
    await setDoc(cardRef, { id: 8, updatedAt: 200 });
    await setDoc(cardRef, { id: 8, updatedAt: 100 }); // cards reconcile by replay instead
  });

  it('rejects updates of a versioned document from a build without _at or with a lower _v', async () => {
    const uid = uniqueUid();
    const a = await newClient(uid, { version: 3 });
    const card = makeCard({ id: 9, revlog: [] });
    await a.storage.write([{ type: 'put', collection: 'cards', doc: card }]);
    await a.storage.flush();
    const ref = doc(a.db, 'users', uid, 'cards', '9');
    const denied = { code: 'permission-denied' };
    // a build that predates _v: its merge keeps the stored _v and _at
    await expect(setDoc(ref, { due: 1, updatedAt: 5 }, { merge: true })).rejects.toMatchObject(
      denied,
    );
    await expect(setDoc(ref, { id: 9, due: 1, updatedAt: 5 })).rejects.toMatchObject(denied);
    // an older versioned build is stopped by the rules too
    const older = await newClient(uid, { version: 2 });
    await expect(
      setDoc(ref, { due: 1, _v: 2, _at: serverTimestamp() }, { merge: true }),
    ).rejects.toMatchObject(denied);
    // the same build keeps writing
    await a.storage.write([{ type: 'put', collection: 'cards', doc: { ...card, due: 2 } }]);
    await a.storage.flush();
    expect(a.storage.status().pending).toBe(0);
    await older.storage.pull();
    expect((await older.storage.get('cards', 9))?.due).toBe(2);
  });
});

describe('incremental pull and soft deletes', () => {
  it('pulls only changed documents and propagates deletions', async () => {
    const uid = uniqueUid();
    const a = await newClient(uid);
    const b = await newClient(uid);
    await a.storage.write([
      { type: 'put', collection: 'decks', doc: { id: 1, name: 'One', updatedAt: 1 } },
      { type: 'put', collection: 'decks', doc: { id: 2, name: 'Two', updatedAt: 1 } },
    ]);
    await a.storage.flush();
    expect((await b.storage.pull()).changed.decks).toHaveLength(2);
    expect((await b.storage.list('decks')).map((d) => d.name).sort()).toEqual(['One', 'Two']);
    expect((await b.storage.pull()).changed.decks).toHaveLength(0);

    await a.storage.write([{ type: 'delete', collection: 'decks', id: 2 }]);
    await a.storage.flush();
    const { changed } = await b.storage.pull();
    expect(changed.decks).toEqual([{ id: 2, _deleted: true }]);
    expect((await b.storage.list('decks')).map((d) => d.name)).toEqual(['One']);
    expect(await b.storage.get('decks', 2)).toBeUndefined();
  });

  it('removes undone revlog entries with arrayRemove', async () => {
    const a = await newClient();
    const card = makeCard({ id: 42, revlog: [] });
    const e1 = {
      t: 1,
      rating: 3,
      state: 0,
      type: 0,
      elapsed: 0,
      duration: 1,
      ivl: -600,
      lastIvl: 0,
      difficulty: 5,
      stability: 2,
    };
    await a.storage.write([{ type: 'put', collection: 'cards', doc: { ...card, revlog: [e1] } }]);
    await a.storage.write([{ type: 'put', collection: 'cards', doc: card, revlogRemove: [e1] }]);
    expect((await a.storage.get('cards', 42))?.revlog).toEqual([]);
  });
});

describe('two devices answering the same card offline', () => {
  it('merges both answers and converges to the same replayed state', async () => {
    const uid = uniqueUid();
    const a = await newClient(uid);
    const b = await newClient(uid);
    const config = defaultDeckConfig(0);
    const T = Date.UTC(2026, 0, 10, 9);

    // shared starting point: a review card with history, synced to both devices
    let start = makeCard({ id: 77, deckId: 1, revlog: [] });
    for (const [t, r] of /** @type {[number, 1|2|3|4][]} */ ([
      [T, 3],
      [T + 10 * 60_000, 3],
      [T + 3 * DAY, 3],
    ])) {
      const { next, entry } = answerCard(start, r, { real: t, study: t }, config, 1000);
      start = { ...start, ...next, revlog: [...start.revlog, entry] };
    }
    await a.storage.write([
      { type: 'put', collection: 'deckConfigs', doc: config },
      {
        type: 'put',
        collection: 'decks',
        doc: { id: 1, name: 'Default', configId: 1, updatedAt: 1 },
      },
      { type: 'put', collection: 'cards', doc: start },
    ]);
    await a.storage.flush();
    await b.storage.pull();

    // both go offline and answer
    await disableNetwork(a.db);
    await disableNetwork(b.db);
    const ta = T + 10 * DAY;
    const tb = T + 11 * DAY;
    const ra = answerCard(start, 3, { real: ta, study: ta }, config, 1000);
    const rb = answerCard(start, 1, { real: tb, study: tb }, config, 1000);
    await a.storage.write([
      {
        type: 'put',
        collection: 'cards',
        doc: { ...start, ...ra.next, revlog: [...start.revlog, ra.entry], updatedAt: ta },
      },
    ]);
    await b.storage.write([
      {
        type: 'put',
        collection: 'cards',
        doc: { ...start, ...rb.next, revlog: [...start.revlog, rb.entry], updatedAt: tb },
      },
    ]);

    // back online: writes reach the server, then each device pulls and reconciles
    await enableNetwork(a.db);
    await a.storage.flush();
    await enableNetwork(b.db);
    await b.storage.flush();
    for (const dev of [a, b]) {
      const { changed } = await dev.storage.pull();
      await reconcileCards(dev.storage, /** @type {any} */ (changed.cards), () => tb + 1);
      await dev.storage.flush();
    }
    await a.storage.pull();
    await b.storage.pull();

    const cardA = /** @type {any} */ (await a.storage.get('cards', 77));
    const cardB = /** @type {any} */ (await b.storage.get('cards', 77));
    expect(cardA.revlog).toHaveLength(5);
    expect(cardB.revlog).toHaveLength(5);
    const expected = replayRevlog(
      { ...start, revlog: [...start.revlog, ra.entry, rb.entry] },
      config,
      [],
    );
    for (const card of [cardA, cardB]) {
      expect(card.due).toBe(expected.due);
      expect(card.stability).toBe(expected.stability);
      expect(card.reps).toBe(expected.reps);
      expect(card.lapses).toBe(expected.lapses);
    }
  });
});

describe('data versions', () => {
  it('an older build stops writing once a newer one wrote, also after a relaunch', async () => {
    const uid = uniqueUid();
    const kv = memoryKeyValue();
    const newer = await newClient(uid, { version: 2 });
    const older = await newClient(uid, { version: 1, keyValue: kv });
    const deck = { id: 1, name: 'Default', configId: 1, updatedAt: 1 };
    await older.storage.write([{ type: 'put', collection: 'decks', doc: deck }]);
    await older.storage.flush();
    await newer.storage.pull();
    await newer.storage.write([
      { type: 'put', collection: 'decks', doc: { ...deck, updatedAt: 2 } },
    ]);
    await newer.storage.flush();

    await older.storage.pull();
    expect(older.storage.status().outdated).toBe(true);
    await expect(
      older.storage.write([{ type: 'put', collection: 'decks', doc: { ...deck, updatedAt: 3 } }]),
    ).rejects.toBeInstanceOf(OutdatedError);
    // the same old build launched again knows it without pulling the deck again
    const relaunched = await newClient(uid, { version: 1, keyValue: kv });
    expect(relaunched.storage.status().outdated).toBe(true);
    // the updated build writes again
    const updated = await newClient(uid, { version: 2, keyValue: kv });
    expect(updated.storage.status().outdated).toBe(false);
    // the version is not part of the document the app sees
    expect(await newer.storage.get('decks', 1)).toEqual({ ...deck, updatedAt: 2 });
  });
});

describe('reconcile after a pull', () => {
  it('leaves a card whose state covers its whole revlog, even if this build computes another', async () => {
    const uid = uniqueUid();
    const a = await newClient(uid);
    const b = await newClient(uid);
    const config = defaultDeckConfig(0);
    const T = Date.UTC(2026, 0, 10, 9);
    let card = makeCard({ id: 78, deckId: 1, revlog: [] });
    for (const [t, r] of /** @type {[number, 1|2|3|4][]} */ ([
      [T, 3],
      [T + 10 * 60_000, 3],
    ])) {
      const { next, entry } = answerCard(card, r, { real: t, study: t }, config, 1000);
      card = { ...card, ...next, revlog: [...card.revlog, entry] };
    }
    // another build scheduled it differently from what this one would
    await a.storage.write([
      { type: 'put', collection: 'deckConfigs', doc: config },
      {
        type: 'put',
        collection: 'decks',
        doc: { id: 1, name: 'Default', configId: 1, updatedAt: 1 },
      },
      { type: 'put', collection: 'cards', doc: { ...card, due: card.due + DAY } },
    ]);
    await a.storage.flush();
    const { changed } = await b.storage.pull();
    expect(changed.cards[0]._rl).toBe(2);
    expect(await reconcileCards(b.storage, /** @type {any} */ (changed.cards), () => T)).toBe(0);
  });
});
