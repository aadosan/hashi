/**
 * Study queue and deck counts. All times are injected; nothing here reads the clock.
 *
 * Rules (SPEC §3, §3.1):
 * Order follows Anki v3 (rslib/src/scheduler/queue/mod.rs CardQueues::iter and
 * queue/builder/mod.rs with the default deck options):
 * - Intraday learning cards that are due now come first, by due time. Those due
 *   within the learn-ahead window (20 min) come only when nothing else is left.
 * - Main queue: reviews mixed with interday learning cards ("mix with reviews"),
 *   then new cards mixed into that ("mix with reviews"), using Anki's Intersperser.
 * - Reviews are ordered by due day, then pseudo-randomly within the day
 *   (ReviewCardOrder::Day = "due, fnvhash(id, mod)"); during catch-up by lowest
 *   retrievability instead.
 * - Per-deck new/review limits apply to the deck and its subdecks; a parent's
 *   limit also caps its children (Anki v3 behavior). Learning cards are not limited.
 * - Buried and suspended cards are excluded. While frozen, nothing is due.
 * - A backlog recovery plan (recovery.js) caps today's reviews across all decks,
 *   orders them by lowest retrievability and holds new cards back.
 */
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from './day.js';
import { easyDayNewFactor, weekdayOfDay } from './load-balancer.js';
import { studyTime } from './clock.js';
import { retrievability } from './fsrs.js';
import { subtreeIds, ancestorIds } from '../model/decks.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../model/decks.js').DeckTree} DeckTree */
/** @typedef {import('./clock.js').ClockState} ClockState */
/** @typedef {import('./clock.js').FreezePeriod} FreezePeriod */

export const LEARN_AHEAD_MS = 20 * 60_000;

/**
 * @typedef {object} SchedContext
 * @property {Card[]} cards
 * @property {Card[]} [waitPartners]  cards outside `cards` that new cards in it wait for
 *   (NoteType.waitFor pairs notes by their first field, not by deck)
 * @property {DeckTree} tree
 * @property {(deckId: number) => DeckConfig} configFor
 * @property {ClockState} clock
 * @property {FreezePeriod[]} periods
 * @property {boolean} catchUp
 * @property {{reviewsLeft: number} | null} [recovery]  a backlog recovery plan runs
 *   (recovery.js): reviews left today across all decks; new cards wait
 * @property {number} [rolloverHour]
 * @property {number} [learnAheadMs]
 */

/** @typedef {'new' | 'learn' | 'review'} Kind */

/**
 * Learning card due by day rather than by time: steps of a day or more, and
 * shorter steps that end after the next day rollover. Anki stores the latter as
 * interday learning too (IntervalKind::maybe_as_days in
 * rslib/src/scheduler/answering/learning.rs), so they mix with reviews.
 * @param {Card} card
 * @param {number} rollover
 */
export function isInterdayLearning(card, rollover) {
  if (card.scheduledDays >= 1) return true;
  return (
    card.lastReview !== null && dayNumber(card.due, rollover) > dayNumber(card.lastReview, rollover)
  );
}

/**
 * What a card counts as right now, or null if it is not available.
 * @param {Card} card
 * @param {number} study
 * @param {number} today
 * @param {number} rollover
 * @param {number} learnAhead
 * @returns {Kind | null}
 */
export function classify(card, study, today, rollover, learnAhead) {
  if (card.suspended) return null;
  if (card.buriedDay !== null && card.buriedDay >= today) return null;
  if (card.state === 0) return 'new';
  if (card.state === 2) return dayNumber(card.due, rollover) <= today ? 'review' : null;
  // learning / relearning: interday steps are due by day, intraday by time
  if (isInterdayLearning(card, rollover))
    return dayNumber(card.due, rollover) <= today ? 'learn' : null;
  return card.due <= study + learnAhead ? 'learn' : null;
}

/**
 * A new card with `waitFor` is held back until the card it waits for was first
 * answered at least `days` study days ago (a card that no longer exists does not
 * hold it back).
 * @param {Card} card
 * @param {Map<number, Card>} byId
 * @param {FreezePeriod[]} periods
 * @param {number} today
 * @param {number} rollover
 */
export function isWaiting(card, byId, periods, today, rollover) {
  const w = card.waitFor;
  if (!w) return false;
  const other = byId.get(w.card);
  if (!other) return false;
  let first = Infinity;
  for (const e of other.revlog) if (e.rating > 0 && e.t < first) first = e.t;
  if (first === Infinity) return true;
  return dayNumber(studyTime(first, periods), rollover) + w.days > today;
}

/**
 * When a waiting card becomes available: the study day it may come, or
 * `pending` while the card it waits for has not been studied yet; null when it
 * does not wait (any more).
 * @param {Card} card
 * @param {Map<number, Card>} byId
 * @param {FreezePeriod[]} periods
 * @param {number} today
 * @param {number} rollover
 * @returns {{pending: true} | {day: number} | null}
 */
export function waitingUntil(card, byId, periods, today, rollover) {
  const w = card.waitFor;
  if (!w || card.state !== 0) return null;
  const other = byId.get(w.card);
  if (!other) return null;
  let first = Infinity;
  for (const e of other.revlog) if (e.rating > 0 && e.t < first) first = e.t;
  if (first === Infinity) return { pending: true };
  const day = dayNumber(studyTime(first, periods), rollover) + w.days;
  return day > today ? { day } : null;
}

/**
 * New cards introduced and reviews done today, per card deck.
 * @param {Card[]} cards
 * @param {FreezePeriod[]} periods
 * @param {number} today
 * @param {number} rollover
 */
export function doneToday(cards, periods, today, rollover) {
  /** @type {Map<number, {newDone: number, reviewDone: number}>} */
  const out = new Map();
  for (const card of cards) {
    for (const e of card.revlog) {
      if (e.rating === 0) continue;
      if (dayNumber(studyTime(e.t, periods), rollover) !== today) continue;
      const d = out.get(card.deckId) ?? { newDone: 0, reviewDone: 0 };
      if (e.state === 0) d.newDone++;
      else if (e.state === 2) d.reviewDone++;
      out.set(card.deckId, d);
    }
  }
  return out;
}

/**
 * The new-card limit of a preset on a weekday (0 = Monday): its own number for
 * that day when the preset has one per weekday, else New cards/day.
 * @param {DeckConfig} cfg
 * @param {number} weekday
 */
export function newCardsOn(cfg, weekday) {
  const days = cfg.newPerWeekday;
  return Array.isArray(days) && days.length === 7 ? days[weekday] : cfg.newPerDay;
}

/**
 * Remaining limits per deck, counting work done in the deck's whole subtree.
 * @param {SchedContext} ctx
 * @param {number} today
 * @param {number} rollover
 */
function remainingLimits(ctx, today, rollover) {
  const done = doneToday(ctx.cards, ctx.periods, today, rollover);
  // easy days follow the real calendar (the study clock lags after freezes)
  const weekday = weekdayOfDay(dayNumber(ctx.clock.real ?? ctx.clock.study, rollover));
  /** @type {Map<number, {newLeft: number, reviewLeft: number}>} */
  const left = new Map();
  for (const id of ctx.tree.byId.keys()) {
    let newDone = 0;
    let reviewDone = 0;
    for (const sub of subtreeIds(ctx.tree, id)) {
      newDone += done.get(sub)?.newDone ?? 0;
      reviewDone += done.get(sub)?.reviewDone ?? 0;
    }
    const cfg = ctx.configFor(id);
    const newFactor = cfg.easyDaysNewCards ? easyDayNewFactor(cfg.easyDays, weekday) : 1;
    const newBase = newCardsOn(cfg, weekday);
    left.set(id, {
      newLeft: ctx.recovery ? 0 : Math.max(0, Math.floor(newBase * newFactor) - newDone),
      reviewLeft: Math.max(0, cfg.reviewsPerDay - reviewDone),
    });
  }
  return left;
}

/**
 * Spread the items of `two` evenly among those of `one`.
 * Port of Anki's Intersperser (rslib/src/scheduler/queue/builder/intersperser.rs):
 * ratio = (len1 + 1) / (len2 + 1); take from `two` when (idx2 + 1) * ratio < idx1 + 1.
 * @template T
 * @param {T[]} one
 * @param {T[]} two
 * @returns {T[]}
 */
export function intersperse(one, two) {
  const ratio = (one.length + 1) / (two.length + 1);
  /** @type {T[]} */
  const out = [];
  let i1 = 0;
  let i2 = 0;
  while (i1 < one.length || i2 < two.length) {
    if (i1 < one.length && i2 < two.length) {
      if ((i2 + 1) * ratio < i1 + 1) out.push(two[i2++]);
      else out.push(one[i1++]);
    } else if (i1 < one.length) out.push(one[i1++]);
    else out.push(two[i2++]);
  }
  return out;
}

/**
 * Stable pseudo-random key within a day, like Anki's fnvhash(id, mod): FNV-1a 32-bit.
 * @param {Card} c
 */
function shuffleKey(c) {
  const s = `${c.id}:${c.updatedAt}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * @typedef {object} Queue
 * @property {Card[]} learning       learning cards due now, by due time
 * @property {Card[]} main           reviews, interday learning and new cards, mixed
 * @property {Card[]} learningAhead  learning cards due within the learn-ahead window
 * @property {{new: number, learn: number, review: number}} counts
 */

/**
 * Build the study queue for a deck and its subdecks.
 * @param {SchedContext} ctx
 * @param {number} rootDeckId
 * @param {Map<number, {newLeft: number, reviewLeft: number}>} [limits] precomputed remaining limits
 * @returns {Queue}
 */
export function buildQueue(ctx, rootDeckId, limits) {
  const empty = {
    learning: [],
    main: [],
    learningAhead: [],
    counts: { new: 0, learn: 0, review: 0 },
  };
  if (ctx.clock.frozen) return empty;
  const rollover = ctx.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  const learnAhead = ctx.learnAheadMs ?? LEARN_AHEAD_MS;
  const study = ctx.clock.study;
  const today = dayNumber(study, rollover);
  const left = limits ?? remainingLimits(ctx, today, rollover);

  const deckIds = subtreeIds(ctx.tree, rootDeckId);
  const inScope = new Set(deckIds);
  /** @type {Map<number, {learn: Card[], review: Card[], new: Card[]}>} */
  const byDeck = new Map(deckIds.map((id) => [id, { learn: [], review: [], new: [] }]));
  /** @type {Map<number, Card> | null} */
  let byId = null;
  for (const card of ctx.cards) {
    if (!inScope.has(card.deckId)) continue;
    const kind = classify(card, study, today, rollover, learnAhead);
    if (kind === 'new' && card.waitFor) {
      byId ??= new Map([...ctx.cards, ...(ctx.waitPartners ?? [])].map((c) => [c.id, c]));
      if (isWaiting(card, byId, ctx.periods, today, rollover)) continue;
    }
    if (kind) byDeck.get(card.deckId)?.[kind].push(card);
  }

  // Limits of the deck, its ancestors within and above the root all apply.
  /** @param {number} deckId */
  const chain = (deckId) => [deckId, ...ancestorIds(ctx.tree, deckId)];
  /** @type {Map<number, {newLeft: number, reviewLeft: number}>} */
  const budget = new Map([...left].map(([k, v]) => [k, { ...v }]));

  /** @type {Card[]} */
  const learning = [];
  /** @type {Card[]} */
  const reviews = [];
  /** @type {Card[]} */
  const news = [];
  /** @type {Map<number, number>} */
  const rCache = new Map();
  /** @param {Card} c */
  const rOf = (c) => {
    let r = rCache.get(c.id);
    if (r === undefined) {
      r = retrievability(c, study, ctx.configFor(c.deckId));
      rCache.set(c.id, r);
    }
    return r;
  };
  /** @param {Card} a @param {Card} b */
  const reviewOrder = (a, b) =>
    ctx.catchUp || ctx.recovery
      ? rOf(a) - rOf(b) || a.due - b.due
      : dayNumber(a.due, rollover) - dayNumber(b.due, rollover) || shuffleKey(a) - shuffleKey(b);

  for (const id of deckIds) {
    const group = /** @type {{learn: Card[], review: Card[], new: Card[]}} */ (byDeck.get(id));
    learning.push(...group.learn);
    const ids = chain(id);
    const revSorted = group.review.sort(reviewOrder);
    for (const c of revSorted) {
      if (!ids.every((d) => (budget.get(d)?.reviewLeft ?? 0) > 0)) break;
      for (const d of ids) /** @type {any} */ (budget.get(d)).reviewLeft--;
      reviews.push(c);
    }
    for (const c of group.new.sort((a, b) => a.position - b.position || a.id - b.id)) {
      if (!ids.every((d) => (budget.get(d)?.newLeft ?? 0) > 0)) break;
      for (const d of ids) /** @type {any} */ (budget.get(d)).newLeft--;
      news.push(c);
    }
  }

  learning.sort((a, b) => a.due - b.due);
  reviews.sort(reviewOrder);
  if (ctx.recovery) reviews.splice(ctx.recovery.reviewsLeft);
  // interday learning (steps of a day or more) is due by day and mixes with reviews
  const intraday = learning.filter((c) => !isInterdayLearning(c, rollover));
  const interday = learning.filter((c) => isInterdayLearning(c, rollover));

  return {
    learning: intraday.filter((c) => c.due <= study),
    main: intersperse(intersperse(reviews, interday), news),
    learningAhead: intraday.filter((c) => c.due > study),
    counts: { new: news.length, learn: learning.length, review: reviews.length },
  };
}

/**
 * Keep the main queue in the order it had when the session started. Anki builds
 * its queues once and pops answered cards (rslib/src/scheduler/queue/mod.rs);
 * rebuilding the mix after every answer would restart the Intersperser each time
 * and show the larger group as one block. Cards still queued keep their earlier
 * place (an undone card returns to its old spot), new arrivals go last.
 * @param {number[]} order  card ids from earlier builds, in display order
 * @param {Card[]} main     freshly built main queue
 * @returns {{main: Card[], order: number[]}}
 */
export function keepOrder(order, main) {
  const byId = new Map(main.map((c) => [c.id, c]));
  const known = new Set(order);
  const added = main.filter((c) => !known.has(c.id)).map((c) => c.id);
  const next = [...order, ...added];
  return {
    main: /** @type {Card[]} */ (next.map((id) => byId.get(id)).filter(Boolean)),
    order: next,
  };
}

/**
 * Next card to show: a learning card due now, then the main queue, then
 * learning cards within the learn-ahead window.
 * @param {Queue} queue
 * @returns {Card | null}
 */
export function nextCard(queue) {
  return queue.learning[0] ?? queue.main[0] ?? queue.learningAhead[0] ?? null;
}

/**
 * Counts for every deck (deck list). Parent counts include children.
 * @param {SchedContext} ctx
 * @returns {Map<number, {new: number, learn: number, review: number}>}
 */
export function deckCounts(ctx) {
  const out = new Map();
  const rollover = ctx.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  const limits = remainingLimits(ctx, dayNumber(ctx.clock.study, rollover), rollover);
  for (const id of ctx.tree.byId.keys()) out.set(id, buildQueue(ctx, id, limits).counts);
  return out;
}

/**
 * Counts of the whole collection: the sum over top-level decks.
 * @param {SchedContext} ctx
 */
export function totalCounts(ctx) {
  const rollover = ctx.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  const limits = remainingLimits(ctx, dayNumber(ctx.clock.study, rollover), rollover);
  const total = { new: 0, learn: 0, review: 0 };
  for (const id of ctx.tree.roots) {
    const c = buildQueue(ctx, id, limits).counts;
    total.new += c.new;
    total.learn += c.learn;
    total.review += c.review;
  }
  if (ctx.recovery) total.review = Math.min(total.review, ctx.recovery.reviewsLeft);
  return total;
}

/**
 * Earliest upcoming learning card due time (study ms), for "come back in X".
 * @param {SchedContext} ctx
 * @param {number} rootDeckId
 */
export function nextLearningDue(ctx, rootDeckId) {
  const inScope = new Set(subtreeIds(ctx.tree, rootDeckId));
  const rollover = ctx.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  let best = Infinity;
  for (const c of ctx.cards) {
    if (!inScope.has(c.deckId) || c.suspended || (c.state !== 1 && c.state !== 3)) continue;
    if (isInterdayLearning(c, rollover)) continue; // due by day, not later today
    if (c.due > ctx.clock.study && c.due < best) best = c.due;
  }
  return Number.isFinite(best) ? best : null;
}
