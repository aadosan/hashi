/**
 * Study session for one deck (and its subdecks).
 * Loads the deck's data once, keeps it in memory, and writes each answer
 * (card + buried siblings + leech tag) in one undoable write.
 */
import { buildDeckTree, subtreeIds, ancestorIds } from '../core/model/decks.js';
import { buildQueue, keepOrder, nextCard, nextLearningDue } from '../core/sched/queue.js';
import { processAnswer } from '../core/sched/answer.js';
import { previewDue } from '../core/sched/fsrs.js';
import { clockAt, studyTime } from '../core/sched/clock.js';
import { inCatchUp } from '../core/sched/freeze.js';
import { balanceContext, dueCounts, moveInCounts } from '../core/sched/load-balancer.js';
import { recoveryLimits, reviewsDoneToday } from '../core/sched/recovery.js';
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from '../core/sched/day.js';
import { normalizeTags } from './collection.js';

/** @typedef {import('./collection.js').CollectionService} CollectionService */
/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').Note} Note */
/** @typedef {import('../core/model/types.js').DeckConfig} DeckConfig */

/**
 * @param {CollectionService} col
 * @param {number} rootDeckId
 */
export async function createStudySession(col, rootDeckId) {
  const { decks, noteTypes, configs } = await col.snapshot();
  const tree = buildDeckTree(decks);
  // Load the whole top-level tree: parent limits count work done in all their subdecks.
  const top = ancestorIds(tree, rootDeckId).at(-1) ?? rootDeckId;
  const scope = new Set(subtreeIds(tree, top));
  const configById = new Map(configs.map((c) => [c.id, c]));
  /** @param {number} deckId */
  const configFor = (deckId) => {
    const deck = tree.byId.get(deckId);
    return /** @type {DeckConfig} */ (configById.get(deck?.configId ?? 1) ?? configById.get(1));
  };
  /** @type {Card[]} */
  let cards = [];
  for (const id of scope)
    cards.push(.../** @type {Card[]} */ (await col.storage.query('cards', 'deckId', id)));
  /** @type {Map<number, Note>} */
  const notes = new Map();
  const ntById = new Map(noteTypes.map((n) => [n.id, n]));
  let settings = await col.getSettings();
  /** Main queue order for the whole session (see keepOrder). @type {number[]} */
  let order = [];
  await col.updateSettings({ lastDeckId: rootDeckId });
  /** @param {number} deckId */
  const presetOf = (deckId) => tree.byId.get(deckId)?.configId ?? 1;
  const allCards = /** @type {Card[]} */ (await col.storage.list('cards'));
  // Reviews due per day in every deck of each preset, for the load balancer.
  let counts = dueCounts(allCards, presetOf);
  /** Backlog recovery plan: today's cap and reviews done outside this tree. */
  let recovery = planFor(allCards);
  let waitPartners = partnersOf(cards, allCards);

  /** @param {Card[]} all */
  function planFor(all) {
    const t = col.now();
    const study = clockAt(t, settings.freezePeriods).study;
    const limits = recoveryLimits(
      settings.recovery,
      all,
      settings.freezePeriods,
      study,
      DEFAULT_ROLLOVER_HOUR,
    );
    if (!limits) return null;
    const today = dayNumber(study, DEFAULT_ROLLOVER_HOUR);
    const outside = all.filter((c) => !scope.has(c.deckId));
    return {
      cap: limits.reviewCap,
      doneOutside: reviewsDoneToday(outside, settings.freezePeriods, today, DEFAULT_ROLLOVER_HOUR),
    };
  }

  /**
   * @param {Card} card
   * @param {number} studyNow
   * @param {number} realNow
   */
  function balanceFor(card, studyNow, realNow) {
    if (!settings.loadBalancer) return null;
    const config = configFor(card.deckId);
    return balanceContext({
      days: counts.get(presetOf(card.deckId)),
      studyNow,
      realNow,
      easyDays: config.easyDays,
      siblings: config.buryReviews
        ? cards.filter((c) => c.noteId === card.noteId && c.id !== card.id)
        : [],
    });
  }

  function ctx() {
    const t = col.now();
    return {
      cards,
      waitPartners,
      tree,
      configFor,
      clock: clockAt(t, settings.freezePeriods),
      periods: settings.freezePeriods,
      catchUp: inCatchUp(settings.freezePeriods, t, settings.catchUpDays),
      recovery: recovery && {
        reviewsLeft: Math.max(
          0,
          recovery.cap -
            recovery.doneOutside -
            reviewsDoneToday(
              cards,
              settings.freezePeriods,
              dayNumber(clockAt(t, settings.freezePeriods).study, DEFAULT_ROLLOVER_HOUR),
              DEFAULT_ROLLOVER_HOUR,
            ),
        ),
      },
    };
  }

  /** @param {number} noteId */
  async function noteOf(noteId) {
    let n = notes.get(noteId);
    if (!n) {
      n = /** @type {Note} */ (await col.getNote(noteId));
      notes.set(noteId, n);
    }
    return n;
  }

  async function reload() {
    settings = await col.getSettings();
    /** @type {Card[]} */
    const fresh = [];
    for (const id of scope)
      fresh.push(.../** @type {Card[]} */ (await col.storage.query('cards', 'deckId', id)));
    cards = fresh;
    notes.clear();
    const all = /** @type {Card[]} */ (await col.storage.list('cards'));
    counts = dueCounts(all, presetOf);
    recovery = planFor(all);
    waitPartners = partnersOf(cards, all);
  }

  /** Current card with everything needed to show it, or null when done. */
  async function current() {
    const c = ctx();
    const built = buildQueue(c, rootDeckId);
    const kept = keepOrder(order, built.main);
    order = kept.order;
    const queue = { ...built, main: kept.main };
    const card = nextCard(queue);
    if (!card) {
      const next = nextLearningDue(c, rootDeckId);
      return { card: null, counts: queue.counts, frozen: c.clock.frozen, nextLearningStudy: next };
    }
    const note = await noteOf(card.noteId);
    const noteType = ntById.get(note.noteTypeId);
    const deck = tree.byId.get(card.deckId);
    const intervals = previewDue(
      card,
      c.clock.study,
      configFor(card.deckId),
      balanceFor(card, c.clock.study, c.clock.real),
    );
    const kind =
      card.state === 1 || card.state === 3 ? 'learn' : card.state === 0 ? 'new' : 'review';
    return {
      card,
      note,
      noteType,
      deck,
      counts: queue.counts,
      frozen: false,
      intervals,
      studyNow: c.clock.study,
      kind,
      catchUp: c.catchUp,
    };
  }

  /**
   * @param {Card} card
   * @param {1 | 2 | 3 | 4} rating
   * @param {number} durationMs
   */
  async function answer(card, rating, durationMs) {
    const t = col.now();
    const at = { real: t, study: studyTime(t, settings.freezePeriods) };
    const siblings = cards.filter((c) => c.noteId === card.noteId && c.id !== card.id);
    const result = processAnswer({
      card,
      siblings,
      rating,
      at,
      config: configFor(card.deckId),
      durationMs,
      balance: balanceFor(card, at.study, at.real),
    });
    moveInCounts(counts, presetOf(card.deckId), card, result.card);
    /** @type {import('../storage/interface.js').WriteOp[]} */
    const ops = [result.card, ...result.buried].map((doc) => ({
      type: 'put',
      collection: 'cards',
      doc,
    }));
    if (result.leech) {
      const note = await noteOf(card.noteId);
      const updated = {
        ...note,
        tags: normalizeTags([...note.tags, 'leech']),
        mod: Math.floor(t / 1000),
        updatedAt: t,
      };
      ops.push({ type: 'put', collection: 'notes', doc: updated });
      notes.set(note.id, updated);
    }
    await col.undo.write(ops, 'Answer', 'answer');
    const changed = new Map([result.card, ...result.buried].map((c) => [c.id, c]));
    cards = cards.map((c) => changed.get(c.id) ?? c);
    return { leech: result.leech };
  }

  /** Undo the last write (answer or card action) and reload. */
  async function undoLast() {
    const entry = await col.undo.undo();
    if (entry) await reload();
    return entry;
  }

  /**
   * Card-level actions from the study screen (suspend, bury, delete note).
   * @param {'suspend' | 'bury' | 'buryNote' | 'deleteNote'} action
   * @param {Card} card
   */
  async function act(action, card) {
    if (action === 'suspend') await col.setSuspended([card.id], true);
    else if (action === 'bury') await col.buryCards([card.id]);
    else if (action === 'deleteNote') await col.deleteNotes([card.noteId]);
    else await col.buryCards(cards.filter((c) => c.noteId === card.noteId).map((c) => c.id));
    await reload();
  }

  /** @param {Card} card @param {0 | 1 | 2 | 3 | 4} flag */
  async function flag(card, flag) {
    await col.setFlag([card.id], card.flag === flag ? 0 : flag);
    await reload();
  }

  return { current, answer, undoLast, act, flag, reload, configFor };
}

/**
 * Cards outside the studied tree that its new cards wait for.
 * @param {Card[]} scoped
 * @param {Card[]} all
 */
function partnersOf(scoped, all) {
  const ids = new Set(scoped.map((c) => c.id));
  const want = new Set();
  for (const c of scoped) if (c.waitFor && !ids.has(c.waitFor.card)) want.add(c.waitFor.card);
  return want.size ? all.filter((c) => want.has(c.id)) : [];
}

/** @typedef {Awaited<ReturnType<typeof createStudySession>>} StudySession */
