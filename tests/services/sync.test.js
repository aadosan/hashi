import { describe, expect, it } from 'vitest';
import { createSync, reconcileCards } from '../../src/services/sync.js';
import { answerCard } from '../../src/core/sched/fsrs.js';
import { config, DAY, makeCard } from '../core/sched/helpers.js';

/** Storage stub whose pull succeeds or fails on demand. */
function stubStorage() {
  const s = {
    fail: false,
    pull: async () => {
      if (s.fail) throw new Error('offline');
      return { changed: { decks: [{ id: 1 }] } };
    },
    status: () => ({ online: true, pending: 0, lastPull: null }),
    subscribe: () => () => {},
  };
  return s;
}

describe('createSync', () => {
  it('runs onPulled after a successful pull, before onChanges', async () => {
    const storage = stubStorage();
    /** @type {string[]} */
    const calls = [];
    const sync = createSync(/** @type {any} */ (storage), {
      onPulled: async () => void calls.push('pulled'),
      onChanges: (n) => void calls.push(`changes ${n}`),
      onError: () => calls.push('error'),
    });
    expect(await sync.run()).toBe(1);
    storage.fail = true;
    expect(await sync.run()).toBe(0);
    expect(calls).toEqual(['pulled', 'changes 1', 'error']);
  });

  it("does not report this device's own writes as changes from other devices", async () => {
    const storage = stubStorage();
    /** @type {any} */ (storage).pull = async () => ({
      changed: { cards: [], decks: [{ id: 1 }, { id: 2 }] },
      foreign: 0,
    });
    /** @type {number[]} */
    const reported = [];
    const sync = createSync(/** @type {any} */ (storage), {
      onChanges: (n) => void reported.push(n),
    });
    await sync.run();
    /** @type {any} */ (storage).pull = async () => ({
      changed: { decks: [{ id: 1 }, { id: 2 }] },
      foreign: 1,
    });
    await sync.run();
    expect(reported).toEqual([1]);
  });
});

describe('reconcileCards', () => {
  const T = Date.UTC(2026, 0, 10, 9);
  const answered = () => {
    let card = makeCard({ id: 5, deckId: 1 });
    const { next, entry } = answerCard(card, 3, { real: T, study: T }, config, 1000);
    return { ...card, ...next, revlog: [entry] };
  };
  /** Storage stub that records the cards written. */
  const storage = () => {
    /** @type {any[]} */
    const written = [];
    return {
      written,
      get: async () => undefined,
      list: async (/** @type {string} */ c) =>
        c === 'decks'
          ? [{ id: 1, name: 'Default', configId: 1 }]
          : c === 'deckConfigs'
            ? [config]
            : [],
      write: async (/** @type {any[]} */ ops) => void written.push(...ops.map((o) => o.doc)),
    };
  };

  it('replays only cards whose revlog grew after their state was computed', async () => {
    const off = { ...answered(), due: answered().due + DAY }; // state another build computed
    const s = storage();
    const n = await reconcileCards(
      /** @type {any} */ (s),
      [
        { ...off, id: 1, _rl: 1 }, // covers its revlog: kept
        { ...off, id: 2, _rl: 0 }, // an answer merged from another device
        { ...off, id: 3 }, // written before _rl existed
      ],
      () => T,
    );
    expect(n).toBe(2);
    expect(s.written.map((c) => c.id)).toEqual([2, 3]);
    expect(s.written[0].due).toBe(answered().due);
  });
});
