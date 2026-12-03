import { describe, expect, it } from 'vitest';
import { processAnswer, isLeech } from '../../../src/core/sched/answer.js';
import { dayNumber } from '../../../src/core/sched/day.js';
import { at, config, DAY, makeCard, reviewCard } from './helpers.js';

const NOW = at(2026, 5, 1, 10);
const atNow = { real: NOW, study: NOW };

describe('isLeech (review.rs leech_threshold_met)', () => {
  it('fires at the threshold and every half threshold, rounding up', () => {
    expect([7, 8, 9, 11, 12, 16].map((n) => isLeech(n, 8))).toEqual([
      false,
      true,
      false,
      false,
      true,
      true,
    ]);
    expect([5, 6, 7, 8, 9].map((n) => isLeech(n, 5))).toEqual([true, false, false, true, false]);
    expect(isLeech(10, 0)).toBe(false);
    // the app's default of 4: tagged at 4, then every 2 lapses
    expect([3, 4, 5, 6, 8].map((n) => isLeech(n, 4))).toEqual([false, true, false, true, true]);
  });
});

describe('processAnswer', () => {
  it('appends a revlog entry with the real timestamp', () => {
    const card = makeCard();
    const { card: next } = processAnswer({
      card,
      siblings: [],
      rating: 3,
      at: { real: NOW + 999, study: NOW },
      config,
      durationMs: 4000,
    });
    expect(next.revlog).toHaveLength(1);
    expect(next.revlog[0].t).toBe(NOW + 999);
    expect(next.lastReview).toBe(NOW); // study clock
  });

  it('buries new and review siblings when answering a review card', () => {
    const card = reviewCard(NOW - DAY, { noteId: 50 });
    const newSib = makeCard({ noteId: 50 });
    const revSib = reviewCard(NOW - DAY, { noteId: 50 });
    const learnSib = makeCard({ noteId: 50, state: 1, due: NOW });
    const { buried } = processAnswer({
      card,
      siblings: [newSib, revSib, learnSib],
      rating: 3,
      at: atNow,
      config,
      durationMs: 1,
    });
    expect(buried.map((c) => c.id).sort()).toEqual([newSib.id, revSib.id].sort());
    expect(buried.every((c) => c.buriedDay === dayNumber(NOW))).toBe(true);
  });

  it('does not bury review siblings when answering a new card', () => {
    const card = makeCard({ noteId: 60 });
    const revSib = reviewCard(NOW - DAY, { noteId: 60 });
    const newSib = makeCard({ noteId: 60 });
    const { buried } = processAnswer({
      card,
      siblings: [revSib, newSib],
      rating: 3,
      at: atNow,
      config,
      durationMs: 1,
    });
    expect(buried.map((c) => c.id)).toEqual([newSib.id]);
  });

  it('respects bury options', () => {
    const card = reviewCard(NOW - DAY, { noteId: 70 });
    const sib = makeCard({ noteId: 70 });
    const { buried } = processAnswer({
      card,
      siblings: [sib],
      rating: 3,
      at: atNow,
      config: { ...config, buryNew: false },
      durationMs: 1,
    });
    expect(buried).toEqual([]);
  });

  it('reports a leech on the 4th lapse (default threshold)', () => {
    const card = reviewCard(NOW - DAY, { lapses: 3 });
    expect(
      processAnswer({ card, siblings: [], rating: 1, at: atNow, config, durationMs: 1 }).leech,
    ).toBe(true);
    const fewer = reviewCard(NOW - DAY, { lapses: 2 });
    expect(
      processAnswer({ card: fewer, siblings: [], rating: 1, at: atNow, config, durationMs: 1 })
        .leech,
    ).toBe(false);
  });
});
