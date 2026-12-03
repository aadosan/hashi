import { describe, expect, it } from 'vitest';
import {
  trainingData,
  reviewCount,
  shouldAutoOptimize,
  AUTO_OPTIMIZE_DAYS,
} from '../../../src/core/sched/optimize.js';
import { schedulerFor, toFsrs, validParams } from '../../../src/core/sched/fsrs.js';
import { at, config, DAY, HOUR, makeCard } from './helpers.js';

const T0 = at(2026, 5, 1, 10);
/** @param {number} t @param {number} rating @param {number} type */
const e = (t, rating, type = 1) => ({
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

describe('trainingData', () => {
  it('turns answers into [rating, days since previous answer]', () => {
    const card = makeCard({
      revlog: [e(T0, 3, 0), e(T0 + HOUR, 3, 0), e(T0 + 3 * DAY, 3), e(T0 + 10 * DAY, 1)],
    });
    expect(trainingData([card], [])).toEqual([
      [
        [3, 0],
        [3, 0],
        [3, 3],
        [1, 7],
      ],
    ]);
  });

  it('starts after the last reset, skips manual entries and incomplete histories', () => {
    const reset = { ...e(T0 + 2 * DAY, 0, 4), ivl: 0 };
    const card = makeCard({
      revlog: [e(T0, 3, 0), e(T0 + DAY, 3), reset, e(T0 + 3 * DAY, 4, 0), e(T0 + 9 * DAY, 3)],
    });
    // history imported without its learning steps
    const partial = makeCard({ revlog: [e(T0, 3), e(T0 + 5 * DAY, 3)] });
    const single = makeCard({ revlog: [e(T0, 3, 0)] });
    const data = trainingData([card, partial, single], []);
    expect(data).toEqual([
      [
        [4, 0],
        [3, 6],
      ],
    ]);
    expect(reviewCount(data)).toBe(1);
  });

  it('counts days on the study clock (frozen days are not gaps)', () => {
    const card = makeCard({ revlog: [e(T0, 3, 0), e(T0 + 10 * DAY, 3)] });
    const frozen = [{ start: T0 + DAY, end: T0 + 6 * DAY }];
    expect(trainingData([card], frozen)[0][1]).toEqual([3, 5]);
  });
});

describe('automatic optimization', () => {
  const answered = (n, from) =>
    Array.from({ length: n }, (_, i) => makeCard({ revlog: [e(from + i, 3, 0)] }));

  it('first run needs 400 answers; then monthly after 200 new ones', () => {
    const now = T0 + 100 * DAY;
    expect(shouldAutoOptimize(config, answered(399, T0), now)).toBe(false);
    expect(shouldAutoOptimize(config, answered(400, T0), now)).toBe(true);
    const recent = { ...config, fsrsOptimizedAt: now - 10 * DAY };
    expect(shouldAutoOptimize(recent, answered(1000, now - 5 * DAY), now)).toBe(false);
    const old = { ...config, fsrsOptimizedAt: now - (AUTO_OPTIMIZE_DAYS + 1) * DAY };
    expect(shouldAutoOptimize(old, answered(199, now - 5 * DAY), now)).toBe(false);
    expect(shouldAutoOptimize(old, answered(200, now - 5 * DAY), now)).toBe(true);
    expect(
      shouldAutoOptimize({ ...old, fsrsAutoOptimize: false }, answered(500, now - DAY), now),
    ).toBe(false);
  });
});

describe('optimized parameters', () => {
  it('are used by the scheduler when valid', () => {
    expect(validParams([1, 2])).toBeNull();
    // w[3]: initial stability after Easy
    const w = schedulerFor(config).parameters.w.map((x, i) => (i === 3 ? x * 3 : x));
    const card = toFsrs(makeCard());
    const now = new Date(T0);
    const plain = schedulerFor(config, false).repeat(card, now)[4].card.scheduled_days;
    const custom = schedulerFor({ ...config, fsrsParams: w }, false).repeat(card, now)[4].card
      .scheduled_days;
    expect(custom).toBeGreaterThan(plain);
  });

  it('cap the initial stabilities', () => {
    const w = [...schedulerFor(config).parameters.w];
    const inflated = [1.54, 9.55, 33.9, 34, ...w.slice(4)];
    expect(validParams(inflated)?.slice(0, 4)).toEqual([1, 3, 5, 15]);
    expect(validParams(w)).toEqual(w);
    const card = toFsrs(makeCard());
    const now = new Date(T0);
    // a new card: Good (10 min step), then Good again graduates within days
    const f = schedulerFor({ ...config, fsrsParams: inflated }, false);
    const step = f.next(card, now, 3).card;
    const grad = f.next(step, new Date(T0 + 10 * 60_000), 3).card;
    expect(grad.scheduled_days).toBeLessThanOrEqual(7);
  });
});
