import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createOptimizer } from '../../src/services/optimize.js';
import { schedulerFor } from '../../src/core/sched/fsrs.js';
import { replayRevlog } from '../../src/core/sched/replay.js';
import { at, config, DAY } from '../core/sched/helpers.js';

let n = 0;
const NOW = at(2026, 9, 1, 10);

/** A card learned 40 days ago and reviewed twice since, consistent with its revlog. */
function historyCard(id) {
  const e = (t, rating, type) => ({
    t,
    rating,
    type,
    state: 0,
    elapsed: 0,
    duration: 0,
    ivl: 0,
    lastIvl: 0,
    difficulty: 0,
    stability: 0,
  });
  const revlog = [
    e(NOW - 40 * DAY, 3, 0),
    e(NOW - 30 * DAY, 3, 1),
    e(NOW - 10 * DAY, id % 5 ? 3 : 1, 1),
  ];
  const base = {
    id,
    noteId: id,
    deckId: 1,
    ord: 0,
    position: 0,
    suspended: false,
    buriedDay: null,
    flag: 0,
    ankiData: null,
    updatedAt: 0,
    revlog,
  };
  return { ...base, ...replayRevlog(/** @type {any} */ (base), config, []) };
}

/** @param {object} reply @param {number} [status] */
async function setup(reply, status = 200) {
  const col = await createCollection(await createIdbStorage(`opt-${n++}`), { now: () => NOW });
  const cards = Array.from({ length: 250 }, (_, i) => historyCard(1000 + i));
  await col.storage.write(cards.map((doc) => ({ type: 'put', collection: 'cards', doc })));
  /** @type {any[]} */
  const sent = [];
  const optimizer = createOptimizer({
    col,
    getIdToken: async () => 'token',
    isOnline: () => true,
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(/** @type {string} */ (init?.body)));
      return new Response(JSON.stringify(reply), { status });
    },
  });
  return { col, optimizer, sent };
}

const params = schedulerFor(config).parameters.w.map((x, i) => (i < 4 ? x * 2 : x));

describe('optimizer service', () => {
  it('applies better parameters, reschedules the preset and can be undone', async () => {
    const { col, optimizer, sent } = await setup({
      params,
      rmse: 0.03,
      currentRmse: 0.05,
      better: true,
      reviews: 500,
    });
    const r = await optimizer.optimizePreset(1);
    expect(sent[0].cards).toHaveLength(250);
    expect(sent[0].current).toBeNull();
    expect(r).toMatchObject({ status: 'updated', rmse: 0.03, previousRmse: 0.05 });
    expect(/** @type {any} */ (r).cards).toBeGreaterThan(0);
    const cfg = await col.deckConfig(1);
    expect(cfg.fsrsParams).toEqual(params);
    expect(cfg.fsrsFit).toEqual({ rmse: 0.03, previousRmse: 0.05, reviews: 500 });
    const card = await col.storage.get('cards', 1000);
    expect(card).toMatchObject(replayRevlog(/** @type {any} */ (card), cfg, []));
    await col.undo.undo();
    expect((await col.deckConfig(1)).fsrsParams).toBeUndefined();
  });

  it('keeps the current parameters when the new ones are not better', async () => {
    const { col, optimizer } = await setup({
      params,
      rmse: 0.06,
      currentRmse: 0.05,
      better: false,
      reviews: 500,
    });
    expect((await optimizer.optimizePreset(1)).status).toBe('kept');
    const cfg = await col.deckConfig(1);
    expect(cfg.fsrsParams).toBeUndefined();
    expect(cfg.fsrsOptimizedAt).toBe(NOW);
  });

  it('runs automatically only when due', async () => {
    const { col, optimizer, sent } = await setup({
      params,
      rmse: 0.03,
      currentRmse: 0.05,
      better: true,
      reviews: 500,
    });
    const done = await optimizer.autoOptimize();
    expect(done.map((d) => d.result.status)).toEqual(['updated']);
    // just optimized: not again
    expect(await optimizer.autoOptimize()).toEqual([]);
    expect(sent).toHaveLength(1);
    await col.updateDeckConfig(1, { fsrsAutoOptimize: false, fsrsOptimizedAt: 0 });
    expect(await optimizer.autoOptimize()).toEqual([]);
  });
});
