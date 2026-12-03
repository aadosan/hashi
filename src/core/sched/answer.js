/**
 * Answering a card: FSRS update, sibling burying and leech detection.
 * Pure: returns the changed records; the caller persists them and keeps the
 * previous versions for undo.
 */
import { answerCard } from './fsrs.js';
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from './day.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */

/**
 * Leech check after a lapse: at the threshold, then every half threshold
 * (rounded up). Default 8 gives 8, 12, 16, ...
 * Ref: rslib/src/scheduler/states/review.rs leech_threshold_met.
 * @param {number} lapses
 * @param {number} threshold
 */
export function isLeech(lapses, threshold) {
  if (threshold <= 0 || lapses < threshold) return false;
  return (lapses - threshold) % Math.max(1, Math.ceil(threshold / 2)) === 0;
}

/**
 * @param {object} p
 * @param {Card} p.card
 * @param {Card[]} p.siblings          other cards of the same note
 * @param {1 | 2 | 3 | 4} p.rating
 * @param {{real: number, study: number}} p.at
 * @param {DeckConfig} p.config
 * @param {number} p.durationMs
 * @param {number} [p.rolloverHour]
 * @param {import('./fsrs.js').Balance | null} [p.balance]  load balancer input (null: plain fuzz)
 * @returns {{card: Card, buried: Card[], leech: boolean}}
 */
export function processAnswer({
  card,
  siblings,
  rating,
  at,
  config,
  durationMs,
  rolloverHour = DEFAULT_ROLLOVER_HOUR,
  balance = null,
}) {
  const { next, entry } = answerCard(card, rating, at, config, durationMs, balance);
  const updated = { ...card, ...next, revlog: [...card.revlog, entry], updatedAt: at.real };
  const today = dayNumber(at.study, rolloverHour);

  // Review siblings are gathered before new cards, so answering a new card does
  // not bury them. Ref: rslib/src/scheduler/bury_and_suspend.rs exclude_earlier_gathered_queues.
  const buryReviews = config.buryReviews && card.state !== 0;
  const buried = siblings
    .filter(
      (s) =>
        s.id !== card.id &&
        !s.suspended &&
        (s.buriedDay === null || s.buriedDay < today) &&
        ((s.state === 0 && config.buryNew) || (s.state === 2 && buryReviews)),
    )
    .map((s) => ({ ...s, buriedDay: today, updatedAt: at.real }));

  const lapsed = card.state === 2 && rating === 1;
  return { card: updated, buried, leech: lapsed && isLeech(updated.lapses, config.leechThreshold) };
}
