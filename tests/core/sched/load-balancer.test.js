import { describe, expect, it } from 'vitest';
import { default_w } from 'ts-fsrs';
import {
  balanceContext,
  balanceInterval,
  dueCounts,
  easyDayModifiers,
  fuzzBounds,
  minimumReviewInterval,
  moveInCounts,
  siblingModifiers,
  weekdayOfDay,
} from '../../../src/core/sched/load-balancer.js';
import { answerCard, previewDue } from '../../../src/core/sched/fsrs.js';
import { replayRevlog } from '../../../src/core/sched/replay.js';
import { dayNumber } from '../../../src/core/sched/day.js';
import { at, config, DAY, reviewCard, makeCard } from './helpers.js';

/** Balance context with the same number of reviews on every day. */
const flat = (
  n = 5,
  easyDays = /** @type {number[]} */ ([]),
  weekday = (/** @type {number} */ o) => o % 7,
) => ({
  countOn: () => n,
  weekdayOf: weekday,
  easyDays,
  siblingDays: /** @type {number[]} */ ([]),
});

describe('fuzz bounds (rslib fuzz.rs tests)', () => {
  it.each([
    [1.0, 1, 1000, 1, 1],
    [2.49, 1, 1000, 2, 2],
    [2.5, 1, 1000, 2, 4],
    [7.0, 1, 1000, 5, 9],
    [17.0, 1, 1000, 14, 20],
    [37.0, 1, 1000, 33, 41],
    [2.0, 2, 1000, 2, 2],
    [2.0, 3, 1000, 3, 4],
    [2.0, 3, 3, 3, 3],
    [6.9, 3, 1000, 5, 9],
    [19.9, 3, 1000, 17, 23],
    [20.1, 3, 1000, 17, 23],
    [100.0, 101, 1000, 101, 108],
    [100.0, 1, 99, 92, 99],
    [100.0, 97, 103, 97, 103],
  ])('%f in [%i, %i] -> %i..%i', (ivl, min, max, lower, upper) => {
    expect(fuzzBounds(ivl, min, max)).toEqual([lower, upper]);
  });

  it('keeps a growing interval from shrinking', () => {
    expect(minimumReviewInterval(2.7269483, 4, 36500)).toBe(4);
    expect(minimumReviewInterval(2.7269483, 5, 36500)).toBe(0);
    expect(minimumReviewInterval(4.591988, 4, 36500)).toBe(5);
  });
});

describe('easy days', () => {
  it('turns a reduced day off only when it has more than its share', () => {
    expect(easyDayModifiers([0.5, 1, 1, 1, 1, 1, 1], [0, 1, 2], [10, 10, 10])).toEqual([
      0.0001, 1, 1,
    ]);
    expect(easyDayModifiers([0.5, 1, 1, 1, 1, 1, 1], [0, 1, 2], [2, 10, 10])).toEqual([1, 1, 1]);
    expect(easyDayModifiers([0, 1, 1, 1, 1, 1, 1], [0, 1], [3, 3])).toEqual([0.0001, 1]);
    expect(easyDayModifiers([], [0, 1], [3, 3])).toEqual([1, 1]);
  });

  it('avoids minimum days when every day already has reviews', () => {
    // only Wednesdays are normal
    const easy = [0, 0, 1, 0, 0, 0, 0];
    for (let seed = 0; seed < 30; seed++) {
      const days = balanceInterval(20, 1, 36500, { ...flat(5, easy), seed: `s${seed}` });
      expect(days !== null && days % 7).toBe(2);
    }
  });

  it('all days minimum behaves like all days normal', () => {
    const normal = balanceInterval(30, 1, 36500, { ...flat(5), seed: 'x' });
    const minimum = balanceInterval(30, 1, 36500, { ...flat(5, [0, 0, 0, 0, 0, 0, 0]), seed: 'x' });
    expect(minimum).toBe(normal);
  });

  it('maps day indexes to weekdays, Monday first', () => {
    expect(weekdayOfDay(dayNumber(at(2026, 10, 19)))).toBe(0); // a Monday
    expect(weekdayOfDay(dayNumber(at(2026, 10, 18)))).toBe(6); // Sunday
  });
});

describe('load balancer', () => {
  it('prefers empty days and is deterministic', () => {
    const ctx = { ...flat(), countOn: (/** @type {number} */ o) => (o === 21 ? 0 : 50), seed: 'a' };
    expect(balanceInterval(20, 1, 36500, ctx)).toBe(21);
    const busy = { ...flat(), seed: 'b' };
    expect(balanceInterval(20, 1, 36500, busy)).toBe(balanceInterval(20, 1, 36500, busy));
  });

  it('does not balance intervals above 90 days', () => {
    expect(balanceInterval(91, 1, 36500, { ...flat(), seed: 'a' })).toBeNull();
    expect(balanceInterval(50, 91, 36500, { ...flat(), seed: 'a' })).toBeNull();
  });

  it('keeps siblings apart', () => {
    expect(siblingModifiers([10], 8, 12)).toEqual([0.4, 0.2, 0.000001, 0.2, 0.4]);
  });

  it('counts reviews per preset and moves answered cards', () => {
    const due = at(2026, 10, 20);
    const a = reviewCard(due, { deckId: 1 });
    const b = reviewCard(due, { deckId: 2 });
    const counts = dueCounts([a, b, makeCard()], (deck) => (deck === 2 ? 7 : 1));
    expect(counts.get(1)?.get(dayNumber(due))).toBe(1);
    expect(counts.get(7)?.get(dayNumber(due))).toBe(1);
    moveInCounts(counts, 1, a, { ...a, due: due + 3 * DAY });
    expect(counts.get(1)?.get(dayNumber(due))).toBe(0);
    expect(counts.get(1)?.get(dayNumber(due + 3 * DAY))).toBe(1);
  });
});

describe('scheduling with the load balancer', () => {
  const now = at(2026, 10, 16, 10);
  const card = reviewCard(now, { stability: 15, scheduledDays: 12, lastReview: now - 12 * DAY });
  const balance = balanceContext({
    days: new Map(),
    studyNow: now,
    realNow: now,
    easyDays: [1, 1, 1, 1, 1, 0, 0],
    siblings: [],
  });

  it('keeps Hard < Good < Easy and matches the preview', () => {
    const preview = previewDue(card, now, config, balance);
    expect(preview[2]).toBeLessThan(preview[3]);
    expect(preview[3]).toBeLessThan(preview[4]);
    const { next, entry } = answerCard(card, 3, { real: now, study: now }, config, 5000, balance);
    expect(next.due).toBe(preview[3]);
    expect(entry.fixedIvl).toBe(true);
    expect(entry.ivl).toBe(next.scheduledDays);
  });

  it('replay keeps the balanced interval', () => {
    // the history before: Easy on a new card, which graduates it (the state answered below)
    const first = answerCard(
      makeCard({ id: card.id }),
      4,
      { real: now - 12 * DAY, study: now - 12 * DAY },
      config,
      5000,
    );
    const before = /** @type {any} */ ({ ...makeCard({ id: card.id }), revlog: [first.entry] });
    const state = { ...before, ...replayRevlog(before, config, []) };
    const { entry } = answerCard(state, 3, { real: now, study: now }, config, 5000, balance);
    expect(entry.fixedIvl).toBe(true);
    const full = { ...before, revlog: [first.entry, entry] };
    const replayed = replayRevlog(/** @type {any} */ (full), config, []);
    expect(replayed.scheduledDays).toBe(entry.ivl);
    expect(replayed.due).toBe(now + entry.ivl * DAY);
  });

  it('replay drops a balanced interval that no longer fits new parameters', () => {
    // optimized parameters with the highest allowed initial stability for Good (5 days)
    // two learning steps, so the second Good graduates the card
    const inflated = {
      ...config,
      learningSteps: ['1m', '10m'],
      fsrsParams: [...default_w.slice(0, 2), 5, 15, ...default_w.slice(4)],
    };
    const t0 = now - 30 * DAY;
    const learn = answerCard(makeCard({ id: 1 }), 3, { real: t0, study: t0 }, inflated, 5000);
    const learning = { ...makeCard({ id: 1 }), ...learn.next };
    const t1 = t0 + 10 * 60_000;
    const grad = answerCard(learning, 3, { real: t1, study: t1 }, inflated, 5000, balance);
    expect(grad.entry.fixedIvl).toBe(true);
    expect(grad.entry.ivl).toBeGreaterThanOrEqual(4);
    const revlog = [learn.entry, grad.entry];
    const card = /** @type {any} */ ({ ...makeCard({ id: 1 }), revlog });
    expect(replayRevlog(card, inflated, []).scheduledDays).toBe(grad.entry.ivl);
    expect(replayRevlog(card, config, []).scheduledDays).toBeLessThan(4);
  });

  it('without a balance context: plain fuzz that the button shows', () => {
    const shown = previewDue(card, now, config)[3];
    // answered a few seconds later the same day: the same interval
    const later = now + 7000;
    const plain = answerCard(card, 3, { real: later, study: later }, config, 5000);
    expect(plain.entry.fixedIvl).toBe(true);
    expect(plain.entry.ivl).toBe(Math.round((shown - now) / DAY));
  });
});

describe('empty days and easy days', () => {
  it('an empty easy day does not attract cards', () => {
    const days = new Map(); // nothing due on any day
    let onEasy = 0;
    for (let i = 0; i < 200; i++) {
      const ctx = balanceContext({
        days,
        studyNow: at(2026, 10, 16, 10),
        realNow: at(2026, 10, 16, 10),
        easyDays: [1, 1, 1, 1, 1, 1, 0], // Sunday off
        siblings: [],
      });
      const picked = balanceInterval(10, 1, 36500, { ...ctx, seed: `s${i}` });
      if (picked !== null && ctx.weekdayOf(picked) === 6) onEasy++;
    }
    expect(onEasy).toBe(0);
  });
});
