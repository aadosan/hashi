import { describe, expect, it } from 'vitest';
import { forgetCard, lastPosition } from '../../../src/core/sched/forget.js';
import { makeCard, reviewCard, at } from './helpers.js';

const T = at(2026, 4, 10, 12);
const opts = { t: T, study: T, nextPosition: 500, restorePosition: true, resetCounts: false };

describe('forgetCard (Anki schedule_as_new)', () => {
  it('uses the position the card had while new', () => {
    expect(lastPosition(makeCard({ position: 7 }))).toBe(7);
    expect(lastPosition(reviewCard(T, { position: 12 }))).toBe(12);
    // imported review cards: Anki's original_position from cards.data
    expect(lastPosition(reviewCard(T, { position: 0, ankiData: '{"pos":33,"s":1}' }))).toBe(33);
    expect(lastPosition(reviewCard(T, { position: 0, ankiData: null }))).toBeNull();
  });

  it('falls back to the end of the new queue', () => {
    const r = forgetCard(reviewCard(T, { position: 0, ankiData: null }), opts);
    expect(r.card.position).toBe(500);
    expect(r.usedNextPosition).toBe(true);
    const p = forgetCard(reviewCard(T, { position: 0, ankiData: null }), {
      ...opts,
      restorePosition: false,
    });
    expect(p.card.position).toBe(500);
  });

  it('keeps or resets counts and logs the choice for replay', () => {
    const card = reviewCard(T, { position: 4, reps: 9, lapses: 2 });
    const kept = forgetCard(card, opts);
    expect(kept.card).toMatchObject({
      state: 0,
      reps: 9,
      lapses: 2,
      position: 4,
      lastReview: null,
    });
    expect(kept.usedNextPosition).toBe(false);
    expect(kept.card.revlog.at(-1)).toMatchObject({ rating: 0, type: 4, ivl: 0, keepCounts: true });
    const zeroed = forgetCard(card, { ...opts, resetCounts: true });
    expect(zeroed.card).toMatchObject({ reps: 0, lapses: 0 });
    expect(zeroed.card.revlog.at(-1)?.keepCounts).toBeUndefined();
  });
});
