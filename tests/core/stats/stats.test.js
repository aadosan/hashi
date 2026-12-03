import { describe, expect, it } from 'vitest';
import { computeStats } from '../../../src/core/stats/stats.js';
import { at, DAY, MIN, makeCard, reviewCard } from '../sched/helpers.js';
import { dayNumber } from '../../../src/core/sched/day.js';

const NOW = at(2026, 4, 10, 12);

/** @param {number} t @param {1|2|3|4} rating @param {0|1|2|3} state */
const entry = (t, rating, state) => ({
  t,
  rating,
  state,
  type: /** @type {const} */ (1),
  elapsed: 1,
  duration: 1000,
  ivl: 1,
  lastIvl: 1,
  difficulty: 5,
  stability: 3,
});

describe('computeStats', () => {
  it('counts answers per real day and true retention on review answers', () => {
    const c = reviewCard(NOW + 3 * DAY, {
      revlog: [
        entry(NOW - 2 * DAY, 3, 0), // learning answer: counted per day, not for retention
        entry(NOW - DAY, 1, 2), // review lapse
        entry(NOW - MIN, 3, 2), // review pass
        { ...entry(NOW - 40 * MIN, 0, 2), rating: 0 }, // manual entry: ignored
        entry(NOW - 40 * DAY, 3, 2), // outside the window
      ],
    });
    const s = computeStats({ cards: [c], periods: [], nowReal: NOW });
    expect(s.daily).toHaveLength(30);
    expect(s.daily.at(-1)?.day).toBe(dayNumber(NOW));
    expect(s.daily.slice(-3).map((b) => b.count)).toEqual([1, 1, 1]);
    expect(s.reviewsToday).toBe(1);
    expect(s.reviewsTotal).toBe(3);
    expect(s.retention).toEqual({ passed: 1, total: 2, rate: 0.5 });
  });

  it('marks days covered by a freeze as frozen', () => {
    const periods = [{ start: NOW - 5 * DAY, end: NOW - 2 * DAY }];
    const s = computeStats({ cards: [], periods, nowReal: NOW });
    const frozen = s.daily.filter((b) => b.frozen).map((b) => dayNumber(NOW) - b.day);
    expect(frozen).toEqual([5, 4, 3]);
  });

  it('counts cards by state and forecasts due cards on the study clock', () => {
    const cards = [
      makeCard(),
      makeCard({ suspended: true }),
      makeCard({ state: 1, due: NOW + 10 * MIN, scheduledDays: 0, lastReview: NOW }),
      reviewCard(NOW - 3 * DAY), // overdue: today
      reviewCard(NOW + 2 * DAY),
      reviewCard(NOW + 20 * DAY), // beyond 14 days
    ];
    const s = computeStats({ cards, periods: [], nowReal: NOW });
    expect(s.states).toEqual({ new: 1, learning: 1, review: 3, suspended: 1 });
    expect(s.forecast).toHaveLength(14);
    expect(s.forecast[0].count).toBe(2);
    expect(s.forecast[2].count).toBe(1);
    expect(s.forecast.reduce((n, f) => n + f.count, 0)).toBe(3);
  });
});
