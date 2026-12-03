import { describe, expect, it } from 'vitest';
import {
  recoveryLimits,
  reviewBacklog,
  averageDailyReviews,
  shouldOfferRecovery,
} from '../../../src/core/sched/recovery.js';
import { buildQueue, totalCounts } from '../../../src/core/sched/queue.js';
import { clockAt } from '../../../src/core/sched/clock.js';
import { dayNumber } from '../../../src/core/sched/day.js';
import { suggestedDays } from '../../../src/ui/components/recovery-banner.js';
import { at, config, DAY, makeCard, reviewCard, deckTree } from './helpers.js';

const NOW = at(2026, 4, 10, 12);
const ROLL = 4;
const today = dayNumber(NOW, ROLL);

/** @param {number} n overdue reviews, by retrievability: older first */
const backlog = (n) =>
  Array.from({ length: n }, (_, i) =>
    reviewCard(NOW - (i + 1) * DAY, { lastReview: NOW - (40 + i) * DAY }),
  );

/** @param {any[]} cards @param {object} [over] */
const ctx = (cards, over = {}) => ({
  cards,
  tree: deckTree(),
  configFor: () => ({ ...config, reviewsPerDay: 9999 }),
  clock: clockAt(NOW, []),
  periods: [],
  catchUp: false,
  ...over,
});

describe('backlog recovery', () => {
  it('counts the waiting reviews and offers a plan only for a real pile', () => {
    const cards = [...backlog(60), reviewCard(NOW), makeCard()];
    expect(reviewBacklog(cards, NOW, ROLL)).toEqual({ due: 61, overdue: 60 });
    expect(shouldOfferRecovery({ overdue: 60 }, 10)).toBe(true);
    expect(shouldOfferRecovery({ overdue: 60 }, 40)).toBe(false); // a normal day and a half
    expect(shouldOfferRecovery({ overdue: 20 }, 1)).toBe(false);
    const answered = reviewCard(NOW + DAY, {
      revlog: [{ t: NOW - DAY, rating: 3, state: 2 }],
    });
    expect(averageDailyReviews([answered], NOW)).toBeCloseTo(1 / 30);
  });

  it('spreads the waiting reviews evenly over the days left', () => {
    const cards = backlog(70);
    const plan = { startDay: today, days: 7, backlog: 70 };
    expect(recoveryLimits(plan, cards, [], NOW, ROLL)).toMatchObject({
      reviewCap: 10,
      done: 0,
      left: 10,
      day: 1,
      days: 7,
    });
    // day 3 of 7: 50 still waiting, 5 days left
    const later = { ...plan, startDay: today - 2 };
    expect(recoveryLimits(later, backlog(50), [], NOW, ROLL)?.reviewCap).toBe(10);
    // over, or caught up early
    expect(recoveryLimits({ ...plan, startDay: today - 7 }, cards, [], NOW, ROLL)).toBeNull();
    expect(recoveryLimits(later, [reviewCard(NOW)], [], NOW, ROLL)).toBeNull();
    expect(recoveryLimits(null, cards, [], NOW, ROLL)).toBeNull();
  });

  it('caps the queue, most forgotten first, and holds new cards back', () => {
    const cards = [...backlog(30), makeCard({ position: 1 })];
    const q = buildQueue(ctx(cards, { recovery: { reviewsLeft: 5 } }), 1);
    expect(q.counts).toEqual({ new: 0, learn: 0, review: 5 });
    // the oldest reviews have the lowest retrievability
    expect(q.main.map((c) => c.id)).toEqual(
      cards
        .slice(25, 30)
        .reverse()
        .map((c) => c.id),
    );
    expect(totalCounts(ctx(cards, { recovery: { reviewsLeft: 5 } })).review).toBe(5);
    expect(buildQueue(ctx(cards), 1).counts.new).toBe(1);
  });

  it('suggests a plan length from the usual daily reviews', () => {
    expect(suggestedDays(60, 20)).toBe(3);
    expect(suggestedDays(300, 20)).toBe(14);
    expect(suggestedDays(150, 20)).toBe(5);
  });
});
