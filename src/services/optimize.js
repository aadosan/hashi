/**
 * FSRS parameter optimization for a preset (the "Optimize" button of Anki's deck
 * options), manual or automatic about once a month.
 *
 * The training data (ratings and day gaps only, no card content) goes to
 * /api/optimize, which runs fsrs-rs. New parameters are kept only when they fit
 * the history better than the current ones. Then every card of the preset is
 * replayed with them, as after any sync (the revlog is the source of truth), so
 * memory states and due dates follow the new model. That write is undoable.
 */
import {
  trainingData,
  reviewCount,
  shouldAutoOptimize,
  MIN_REVIEWS_TO_OPTIMIZE,
} from '../core/sched/optimize.js';
import { reconcile } from '../core/sched/replay.js';

/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('./collection.js').CollectionService} CollectionService */

/**
 * @typedef {{status: 'updated', rmse: number, previousRmse: number, reviews: number, cards: number}
 *   | {status: 'kept', rmse: number, previousRmse: number, reviews: number}
 *   | {status: 'not_enough_data', reviews: number}} OptimizeResult
 */

export class OptimizeError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @param {{
 *   col: CollectionService,
 *   getIdToken: (() => Promise<string>) | null,
 *   fetchImpl?: typeof fetch,
 *   endpoint?: string,
 *   isOnline?: () => boolean,
 * }} deps
 */
export function createOptimizer(deps) {
  const { col } = deps;
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const endpoint = deps.endpoint ?? '/api/optimize';
  const isOnline = deps.isOnline ?? (() => navigator.onLine);
  /** @type {Promise<unknown> | null} */
  let running = null;

  /** Cards of the decks using a preset (as Anki, a subdeck with its own preset is not included). */
  async function cardsOfPreset(/** @type {number} */ configId) {
    const decks = await col.listDecks();
    const ids = decks.filter((d) => d.configId === configId).map((d) => d.id);
    /** @type {Card[]} */
    const cards = [];
    for (const id of ids)
      cards.push(.../** @type {Card[]} */ (await col.storage.query('cards', 'deckId', id)));
    return cards;
  }

  /**
   * @param {number} configId
   * @returns {Promise<OptimizeResult>}
   */
  async function optimizePreset(configId) {
    if (!deps.getIdToken) throw new OptimizeError('auth');
    if (!isOnline()) throw new OptimizeError('offline');
    const config = /** @type {DeckConfig} */ (await col.storage.get('deckConfigs', configId));
    if (!config) throw new OptimizeError('unknown_preset');
    const settings = await col.getSettings();
    const cards = await cardsOfPreset(configId);
    const data = trainingData(cards, settings.freezePeriods);
    const t = col.now();
    if (reviewCount(data) < MIN_REVIEWS_TO_OPTIMIZE) {
      await col.storage.write([
        {
          type: 'put',
          collection: 'deckConfigs',
          doc: { ...config, fsrsOptimizedAt: t, updatedAt: t },
        },
      ]);
      return { status: 'not_enough_data', reviews: reviewCount(data) };
    }

    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await deps.getIdToken()}`,
        },
        body: JSON.stringify({
          cards: data,
          current: config.fsrsParams ?? null,
          relearningSteps: config.relearningSteps.length,
        }),
      });
    } catch {
      throw new OptimizeError('offline');
    }
    const out = await res.json().catch(() => ({}));
    if (res.status === 422) {
      // the server counts only long-term reviews: note the attempt, or the automatic
      // run would send the history again on every start
      const fresh = /** @type {DeckConfig} */ (await col.storage.get('deckConfigs', configId));
      const at = col.now();
      await col.storage.write([
        {
          type: 'put',
          collection: 'deckConfigs',
          doc: { ...fresh, fsrsOptimizedAt: at, updatedAt: at },
        },
      ]);
      return { status: 'not_enough_data', reviews: out.reviews ?? 0 };
    }
    if (!res.ok) throw new OptimizeError(out.error ?? `http_${res.status}`);

    // the preset may have changed while the server was working
    const fresh = /** @type {DeckConfig} */ (await col.storage.get('deckConfigs', configId));
    const now = col.now();
    if (!out.better) {
      await col.storage.write([
        {
          type: 'put',
          collection: 'deckConfigs',
          doc: { ...fresh, fsrsOptimizedAt: now, updatedAt: now },
        },
      ]);
      return {
        status: 'kept',
        rmse: out.rmse,
        previousRmse: out.currentRmse,
        reviews: out.reviews,
      };
    }
    /** @type {DeckConfig} */
    const updated = {
      ...fresh,
      fsrsParams: out.params,
      fsrsOptimizedAt: now,
      fsrsFit: { rmse: out.rmse, previousRmse: out.currentRmse, reviews: out.reviews },
      updatedAt: now,
    };
    const changed = await rescheduled(updated, settings.freezePeriods, now);
    await col.undo.write(
      [
        { type: 'put', collection: 'deckConfigs', doc: updated },
        ...changed.map((doc) => /** @type {const} */ ({ type: 'put', collection: 'cards', doc })),
      ],
      'Optimize FSRS parameters',
    );
    return {
      status: 'updated',
      rmse: out.rmse,
      previousRmse: out.currentRmse,
      reviews: out.reviews,
      cards: changed.length,
    };
  }

  /**
   * Cards of the preset replayed with its (new) parameters.
   * @param {DeckConfig} config
   * @param {import('../core/sched/clock.js').FreezePeriod[]} periods
   * @param {number} now
   */
  async function rescheduled(config, periods, now) {
    const cards = await cardsOfPreset(config.id);
    /** @type {Card[]} */
    const out = [];
    for (const card of cards) {
      const fixed = reconcile(card, config, periods);
      if (fixed) out.push({ ...card, ...fixed, updatedAt: now });
    }
    return out;
  }

  /** Back to the default parameters (cards are replayed with them). */
  async function resetPreset(/** @type {number} */ configId) {
    const config = /** @type {DeckConfig} */ (await col.storage.get('deckConfigs', configId));
    const settings = await col.getSettings();
    const now = col.now();
    const { fsrsParams: _p, fsrsFit: _f, ...rest } = config;
    const updated = /** @type {DeckConfig} */ ({ ...rest, updatedAt: now });
    const changed = await rescheduled(updated, settings.freezePeriods, now);
    await col.undo.write(
      [
        { type: 'put', collection: 'deckConfigs', doc: updated },
        ...changed.map((doc) => /** @type {const} */ ({ type: 'put', collection: 'cards', doc })),
      ],
      'Reset FSRS parameters',
    );
    return changed.length;
  }

  /**
   * Optimize every preset in use that is due (about monthly, after enough new
   * answers). One run at a time; failures are left for the next run.
   * @returns {Promise<Array<{name: string, result: OptimizeResult}>>}
   */
  async function autoOptimize() {
    if (running || !deps.getIdToken || !isOnline()) return [];
    const run = (async () => {
      const [decks, configs] = await Promise.all([
        col.listDecks(),
        /** @type {Promise<DeckConfig[]>} */ (col.storage.list('deckConfigs')),
      ]);
      const used = new Set(decks.map((d) => d.configId));
      /** @type {Array<{name: string, result: OptimizeResult}>} */
      const done = [];
      for (const config of configs) {
        if (!used.has(config.id)) continue;
        const cards = await cardsOfPreset(config.id);
        if (!shouldAutoOptimize(config, cards, col.now())) continue;
        try {
          done.push({ name: config.name, result: await optimizePreset(config.id) });
        } catch (e) {
          console.warn('[optimize]', config.name, e);
        }
      }
      return done;
    })();
    running = run;
    try {
      return await run;
    } finally {
      running = null;
    }
  }

  return { optimizePreset, resetPreset, autoOptimize };
}

/** @typedef {ReturnType<typeof createOptimizer>} Optimizer */
