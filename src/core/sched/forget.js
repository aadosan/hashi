/**
 * Reset cards to new ("Forget" in Anki). Port of Card::schedule_as_new and
 * Card::last_position (rslib/src/scheduler/new.rs):
 * - restorePosition: a new card keeps its position; a card that was studied goes
 *   back to the position it had while it was new (Anki's original_position, kept
 *   in cards.data "pos" for imported cards). Without one it goes to the end.
 * - resetCounts: also set reps and lapses to 0 (off by default, like Anki).
 * The revlog gets a manual entry (rating 0, type 4, ivl 0) so replay reproduces
 * the reset on every device; `keepCounts` on it tells replay to keep reps/lapses.
 */
import { newCardState } from './fsrs.js';

/** @typedef {import('../model/types.js').Card} Card */

/**
 * Position the card had as a new card, or null when unknown.
 * @param {Card} card
 */
export function lastPosition(card) {
  if (card.state === 0) return card.position;
  // cards studied in this app keep their position field from when they were new
  if (card.position > 0) return card.position;
  try {
    const pos = card.ankiData ? JSON.parse(card.ankiData).pos : undefined;
    return Number.isInteger(pos) && pos >= 0 ? pos : null;
  } catch {
    return null;
  }
}

/**
 * @param {Card} card
 * @param {{t: number, study: number, nextPosition: number, restorePosition: boolean, resetCounts: boolean}} o
 *   t: real ms of the reset; study: the same moment on the study clock
 * @returns {{card: Card, usedNextPosition: boolean}}
 */
export function forgetCard(card, o) {
  const restored = o.restorePosition ? lastPosition(card) : null;
  const fresh = newCardState(o.study);
  return {
    card: {
      ...card,
      ...fresh,
      reps: o.resetCounts ? 0 : card.reps,
      lapses: o.resetCounts ? 0 : card.lapses,
      position: restored ?? o.nextPosition,
      buriedDay: null,
      revlog: [
        ...card.revlog,
        {
          t: o.t,
          rating: 0,
          state: card.state,
          type: 4,
          elapsed: 0,
          duration: 0,
          ivl: 0,
          lastIvl: card.revlog.at(-1)?.ivl ?? 0,
          difficulty: 0,
          stability: 0,
          ...(o.resetCounts ? {} : { keepCounts: true }),
        },
      ],
    },
    usedNextPosition: restored === null,
  };
}
