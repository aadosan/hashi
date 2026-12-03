/**
 * Sync (SPEC §9.1, §10): pull changes on launch, focus, visibilitychange and when
 * the connection returns (iOS has no background sync). After a pull, cards whose
 * revlog was merged from several devices are reconciled by replaying it (SPEC §3).
 *
 * Only those: a card whose stored state was computed from its whole revlog (`_rl`,
 * written with every card) keeps it, even where this build would compute another
 * one (other code, changed steps). Devices then never rewrite each other's cards;
 * scheduling changes reach existing cards with the next answer or an explicit
 * replay (new FSRS parameters), as in Anki.
 */
import { reconcile } from '../core/sched/replay.js';
import { setTimeZone } from '../core/sched/day.js';
import { buildDeckTree } from '../core/model/decks.js';
import { withDefaults } from './settings.js';
import { BATCH_SIZE } from './import.js';

/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../storage/interface.js').WriteOp} WriteOp */

/**
 * @typedef {import('../storage/interface.js').Storage & {
 *   pull: () => Promise<{changed: Record<string, any[]>, foreign?: number}>,
 *   status: () => {online: boolean, connecting?: boolean, pending: number, lastPull: number | null},
 *   subscribe: (fn: (s: any) => void) => () => void,
 * }} SyncableStorage
 */

/**
 * True when answers from another device were merged into the revlog after the
 * stored state was computed (or the card predates `_rl`).
 * @param {Card} card
 */
export const missesAnswers = (card) => card._rl !== card.revlog.length;

/**
 * Reconcile cards after a pull. Pure apart from the storage reads/writes.
 * @param {import('../storage/interface.js').Storage} storage
 * @param {Card[]} cards   changed (not deleted) cards; those that miss no answers are skipped
 * @param {() => number} now
 * @returns {Promise<number>} number of cards rewritten
 */
export async function reconcileCards(storage, cards, now) {
  cards = cards.filter(missesAnswers);
  if (!cards.length) return 0;
  const [settingsDoc, decks, configs] = await Promise.all([
    storage.get('settings', 'main'),
    storage.list('decks'),
    storage.list('deckConfigs'),
  ]);
  const settings = withDefaults(/** @type {any} */ (settingsDoc));
  const periods = settings.freezePeriods;
  // count days in the collection's zone, also when it arrived in this very pull
  if (settings.timeZone) setTimeZone(settings.timeZone);
  const tree = buildDeckTree(/** @type {any} */ (decks));
  const configById = new Map(/** @type {DeckConfig[]} */ (configs).map((c) => [c.id, c]));
  /** @param {number} deckId */
  const configFor = (deckId) =>
    /** @type {DeckConfig} */ (
      configById.get(tree.byId.get(deckId)?.configId ?? 1) ?? configById.get(1)
    );
  /** @type {WriteOp[]} */
  const ops = [];
  for (const card of cards) {
    const cfg = configFor(card.deckId);
    if (!cfg) continue;
    const fixed = reconcile(card, cfg, periods);
    if (fixed)
      ops.push({ type: 'put', collection: 'cards', doc: { ...card, ...fixed, updatedAt: now() } });
  }
  for (let i = 0; i < ops.length; i += BATCH_SIZE)
    await storage.write(ops.slice(i, i + BATCH_SIZE));
  return ops.length;
}

/**
 * @param {SyncableStorage} storage
 * @param {{now?: () => number, onChanges?: (count: number) => void, onPulled?: () => Promise<void> | void, onError?: (e: unknown) => void, minIntervalMs?: number, retryIntervalMs?: number}} [opts]
 *   onPulled: after every successful pull, before onChanges
 */
export function createSync(storage, opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const minInterval = opts.minIntervalMs ?? 15_000;
  const retryInterval = opts.retryIntervalMs ?? 30_000;
  /** @type {Promise<number> | null} */
  let running = null;
  let last = 0;

  /**
   * Pull and reconcile. Returns the number of changed documents.
   * @param {{rethrow?: boolean}} [o]  rethrow errors (first pull at startup)
   */
  async function run(o = {}) {
    if (running) return running;
    running = (async () => {
      try {
        const { changed, foreign } = await storage.pull();
        const total = Object.values(changed).reduce((n, list) => n + list.length, 0);
        // this device's own writes come back in the pull too: count only the others
        const fromOthers = foreign ?? total;
        const cards = /** @type {Card[]} */ (changed.cards ?? []).filter(
          (c) => !(/** @type {any} */ (c)._deleted),
        );
        await reconcileCards(storage, cards, now);
        last = now();
        await opts.onPulled?.();
        if (fromOthers) opts.onChanges?.(fromOthers);
        return total;
      } catch (e) {
        opts.onError?.(e);
        if (o.rethrow) throw e;
        return 0;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Run when the app comes back to the foreground or online (throttled). */
  function attach() {
    const maybe = () => {
      if (now() - last >= minInterval) run();
    };
    window.addEventListener('focus', maybe);
    window.addEventListener('online', () => run());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') maybe();
    });
    // The 'online' event never fires where the browser kept claiming a connection
    // (iOS airplane mode), so retry while the server is unreachable.
    setInterval(() => {
      if (!storage.status().online && document.visibilityState === 'visible') run();
    }, retryInterval);
  }

  return { run, attach };
}
