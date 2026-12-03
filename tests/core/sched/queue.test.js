import { describe, expect, it } from 'vitest';
import {
  buildQueue,
  deckCounts,
  intersperse,
  keepOrder,
  nextCard,
  waitingUntil,
} from '../../../src/core/sched/queue.js';
import { clockAt } from '../../../src/core/sched/clock.js';
import { dayNumber } from '../../../src/core/sched/day.js';
import { inCatchUp } from '../../../src/core/sched/freeze.js';
import { at, config, DAY, MIN, makeCard, reviewCard, deckTree } from './helpers.js';

const NOW = at(2026, 4, 10, 12);

/** @param {object} over */
function ctx(cards, over = {}) {
  return {
    cards,
    tree: deckTree(),
    configFor: () => config,
    clock: clockAt(NOW, []),
    periods: [],
    catchUp: false,
    ...over,
  };
}

describe('buildQueue', () => {
  it('puts due learning first, reviews by due, new interleaved', () => {
    const learn = makeCard({
      state: 1,
      due: NOW - MIN,
      scheduledDays: 0,
      lastReview: NOW - 10 * MIN,
    });
    const r1 = reviewCard(NOW - 2 * DAY);
    const r2 = reviewCard(NOW - DAY);
    const n1 = makeCard({ position: 1 });
    const q = buildQueue(ctx([r2, n1, learn, r1]), 1);
    expect(nextCard(q)).toBe(learn);
    expect(q.main.filter((c) => c.state === 2)).toEqual([r1, r2]);
    expect(q.counts).toEqual({ new: 1, learn: 1, review: 2 });
  });

  it('shows learning cards within the learn-ahead window only when nothing else is left', () => {
    const soon = makeCard({ state: 1, due: NOW + 10 * MIN, scheduledDays: 0 });
    const fresh = makeCard();
    expect(nextCard(buildQueue(ctx([soon, fresh]), 1))).toBe(fresh);
    expect(nextCard(buildQueue(ctx([soon]), 1))).toBe(soon);
    expect(buildQueue(ctx([soon, fresh]), 1).counts.learn).toBe(1);
  });

  it('respects learn-ahead and future dues', () => {
    const soon = makeCard({ state: 1, due: NOW + 15 * MIN, scheduledDays: 0 });
    const later = makeCard({ state: 1, due: NOW + 30 * MIN, scheduledDays: 0 });
    const tomorrow = reviewCard(NOW + DAY);
    expect(buildQueue(ctx([soon, later, tomorrow]), 1).counts).toEqual({
      new: 0,
      learn: 1,
      review: 0,
    });
  });

  it('excludes suspended and buried cards; buried return next day', () => {
    const today = dayNumber(NOW);
    const s = reviewCard(NOW - DAY, { suspended: true });
    const b = reviewCard(NOW - DAY, { buriedDay: today });
    expect(buildQueue(ctx([s, b]), 1).counts.review).toBe(0);
    const tomorrow = ctx([s, b], { clock: clockAt(NOW + DAY, []) });
    expect(buildQueue(tomorrow, 1).counts.review).toBe(1);
  });

  it('tells when a waiting card comes', () => {
    const rec = makeCard();
    const prod = makeCard({ waitFor: { card: rec.id, days: 14 } });
    const byId = new Map([rec, prod].map((c) => [c.id, c]));
    const today = dayNumber(NOW);
    expect(waitingUntil(prod, byId, [], today, 4)).toEqual({ pending: true });
    rec.revlog = [{ t: NOW - 2 * DAY, rating: 3, state: 0 }];
    expect(waitingUntil(prod, byId, [], today, 4)).toEqual({ day: dayNumber(NOW - 2 * DAY) + 14 });
    expect(waitingUntil(prod, byId, [], today + 12, 4)).toBeNull();
    expect(waitingUntil(makeCard(), byId, [], today, 4)).toBeNull();
  });

  it('holds a card back for its pair in another top-level deck', () => {
    const rec = makeCard({ deckId: 99 }); // outside the studied tree, not studied yet
    const prod = makeCard({ waitFor: { card: rec.id, days: 14 } });
    // without the pair the card counts as free (the pair looks deleted)
    expect(buildQueue(ctx([prod]), 1).counts.new).toBe(1);
    expect(buildQueue(ctx([prod], { waitPartners: [rec] }), 1).counts.new).toBe(0);
  });

  it('uses the number of new cards set for the weekday', () => {
    const cards = Array.from({ length: 30 }, (_, i) => makeCard({ position: i }));
    // NOW is a Sunday (weekday 6 with Monday = 0)
    const weekday = (((dayNumber(NOW) + 3) % 7) + 7) % 7;
    const perDay = [1, 2, 3, 4, 5, 6, 7];
    const q = buildQueue(
      ctx(cards, { configFor: () => ({ ...config, newPerWeekday: perDay }) }),
      1,
    );
    expect(q.counts.new).toBe(perDay[weekday]);
    // null: back to New cards/day
    const plain = buildQueue(
      ctx(cards, { configFor: () => ({ ...config, newPerWeekday: null }) }),
      1,
    );
    expect(plain.counts.new).toBe(20);
  });

  it('applies the new-card limit including cards introduced today', () => {
    const cards = Array.from({ length: 30 }, (_, i) => makeCard({ position: i }));
    expect(buildQueue(ctx(cards), 1).counts.new).toBe(20);
    cards[0].state = 1;
    cards[0].revlog = [
      {
        t: NOW - MIN,
        rating: 3,
        state: 0,
        type: 0,
        elapsed: 0,
        duration: 1,
        ivl: -600,
        lastIvl: 0,
        difficulty: 5,
        stability: 2,
      },
    ];
    cards[0].due = NOW + 5 * DAY; // not due as learning
    expect(buildQueue(ctx(cards), 1).counts.new).toBe(19);
  });

  it('caps child decks by the parent limit and includes children in parent counts', () => {
    const tree = deckTree([
      { id: 1, name: 'P', configId: 1, updatedAt: 0 },
      { id: 2, name: 'P::A', configId: 2, updatedAt: 0 },
      { id: 3, name: 'P::B', configId: 2, updatedAt: 0 },
    ]);
    const small = { ...config, newPerDay: 3 };
    const big = { ...config, newPerDay: 10 };
    const cards = [
      ...Array.from({ length: 5 }, (_, i) => makeCard({ deckId: 2, position: i })),
      ...Array.from({ length: 5 }, (_, i) => makeCard({ deckId: 3, position: 10 + i })),
    ];
    const c = ctx(cards, {
      tree,
      configFor: (/** @type {number} */ id) => (id === 1 ? small : big),
    });
    const counts = deckCounts(c);
    expect(counts.get(1)?.new).toBe(3);
    expect(counts.get(2)?.new).toBe(3); // child capped by parent limit
    expect(counts.get(3)?.new).toBe(3);
  });

  it('shows nothing while frozen', () => {
    const cards = [
      reviewCard(NOW - DAY),
      makeCard(),
      makeCard({ state: 1, due: NOW - MIN, scheduledDays: 0 }),
    ];
    const periods = [{ start: NOW - DAY, end: null }];
    const c = ctx(cards, { clock: clockAt(NOW, periods), periods });
    expect(buildQueue(c, 1)).toEqual({
      learning: [],
      main: [],
      learningAhead: [],
      counts: { new: 0, learn: 0, review: 0 },
    });
    expect(deckCounts(c).get(1)).toEqual({ new: 0, learn: 0, review: 0 });
  });

  it('keeps cards not yet due after unfreezing (study clock shifted)', () => {
    // due in 2 days at freeze time; frozen 5 days; 1 real day after unfreeze it is still not due
    const freezeStart = NOW - 6 * DAY;
    const card = reviewCard(freezeStart + 2 * DAY);
    const periods = [{ start: freezeStart, end: freezeStart + 5 * DAY }];
    expect(
      buildQueue(ctx([card], { clock: clockAt(NOW, periods), periods }), 1).counts.review,
    ).toBe(0);
    expect(buildQueue(ctx([card]), 1).counts.review).toBe(1); // without the freeze it would be due
  });

  it('orders reviews by lowest retrievability during catch-up', () => {
    // same due, different stability: lower stability = lower retrievability
    const weak = reviewCard(NOW - DAY, { stability: 2, lastReview: NOW - 10 * DAY });
    const strong = reviewCard(NOW - 3 * DAY, { stability: 50, lastReview: NOW - 13 * DAY });
    const periods = [{ start: NOW - 20 * DAY, end: NOW - 15 * DAY }];
    const normal = buildQueue(ctx([weak, strong]), 1);
    expect(normal.main).toEqual([strong, weak]); // by due date
    const catchUp = inCatchUp(periods, NOW + 0, 7);
    expect(catchUp).toBe(false); // ended 15 days ago: outside the window
    const recent = [{ start: NOW - 5 * DAY, end: NOW - DAY }];
    expect(inCatchUp(recent, NOW, 7)).toBe(true);
    const q = buildQueue(ctx([weak, strong], { catchUp: true }), 1);
    expect(q.main).toEqual([weak, strong]);
  });

  it('keeps daily limits during catch-up', () => {
    const cards = Array.from({ length: 250 }, (_, i) =>
      reviewCard(NOW - DAY, { stability: 1 + i }),
    );
    expect(buildQueue(ctx(cards, { catchUp: true }), 1).counts.review).toBe(200);
  });
});

describe('intersperse (intersperser.rs tests)', () => {
  it('matches Anki', () => {
    const a = [1, 2, 3];
    expect(intersperse(a, [11, 22, 33])).toEqual([1, 11, 2, 22, 3, 33]);
    expect(intersperse(a, [11, 22])).toEqual([1, 11, 2, 22, 3]);
    expect(intersperse(a, [11, 22, 33, 44, 55, 66])).toEqual([11, 1, 22, 33, 2, 44, 55, 3, 66]);
    expect(intersperse(a, [11, 22, 33, 44, 55, 66, 77, 88])).toEqual([
      11, 22, 1, 33, 44, 2, 55, 66, 3, 77, 88,
    ]);
    expect(intersperse([], [1])).toEqual([1]);
    expect(intersperse([1], [])).toEqual([1]);
  });
});

describe('Anki-like mixing', () => {
  it('mixes new cards and interday learning among reviews instead of blocks', () => {
    const reviews = Array.from({ length: 8 }, (_, i) =>
      reviewCard(NOW - DAY, { stability: 10 + i }),
    );
    const news = Array.from({ length: 4 }, (_, i) => makeCard({ position: i }));
    const dayLearn = makeCard({ state: 1, scheduledDays: 1, due: NOW - DAY });
    const q = buildQueue(ctx([...news, ...reviews, dayLearn]), 1);
    const kinds = q.main.map((c) => (c.state === 0 ? 'n' : c.state === 1 ? 'l' : 'r')).join('');
    expect(q.learning).toEqual([]);
    expect(kinds).toHaveLength(13);
    expect(kinds).not.toMatch(/nnn|^r{8}/); // no block of new cards, reviews do not all come first
    expect(kinds.indexOf('l')).toBeGreaterThan(0);
    expect(q.counts).toEqual({ new: 4, learn: 1, review: 8 });
  });

  it('treats a short step that ended after the rollover as interday learning (maybe_as_days)', () => {
    // answered yesterday 03:55 with a 10 min step: due after the 04:00 rollover
    const crossed = makeCard({
      state: 1,
      scheduledDays: 0,
      lastReview: at(2026, 4, 9, 3, 55),
      due: at(2026, 4, 9, 4, 5),
    });
    // answered yesterday evening, 10 min step on the same study day
    const sameDay = makeCard({
      state: 1,
      scheduledDays: 0,
      lastReview: at(2026, 4, 9, 22, 0),
      due: at(2026, 4, 9, 22, 10),
    });
    const reviews = Array.from({ length: 4 }, () => reviewCard(NOW - DAY));
    const q = buildQueue(ctx([crossed, sameDay, ...reviews]), 1);
    expect(q.learning).toEqual([sameDay]);
    expect(q.main).toContain(crossed);
    expect(q.main[0]).not.toBe(crossed);
    expect(q.counts.learn).toBe(2);
  });

  it('orders reviews by due day, shuffled within the day, stable across rebuilds', () => {
    const older = reviewCard(NOW - 3 * DAY);
    const sameDay = Array.from({ length: 6 }, (_, i) => reviewCard(NOW - DAY + i * 60_000));
    const q1 = buildQueue(ctx([...sameDay, older]), 1);
    const q2 = buildQueue(ctx([older, ...sameDay].reverse()), 1);
    expect(q1.main[0]).toBe(older);
    expect(q1.main.map((c) => c.id)).toEqual(q2.main.map((c) => c.id));
    // not simply by due time within the day
    const byTime = [...sameDay].sort((a, b) => a.due - b.due).map((c) => c.id);
    expect(q1.main.slice(1).map((c) => c.id)).not.toEqual(byTime);
  });
});

describe('keepOrder', () => {
  it('keeps earlier positions, drops answered cards and appends new arrivals', () => {
    const [a, b, c, d] = [1, 2, 3, 4].map((id) => makeCard({ id }));
    const first = keepOrder([], [a, b, c]);
    expect(first.main).toEqual([a, b, c]);
    // a answered; the rebuilt mix starts elsewhere and d became due
    const next = keepOrder(first.order, [c, d, b]);
    expect(next.main).toEqual([b, c, d]);
    // undo brings a back to its old place
    expect(keepOrder(next.order, [b, c, d, a]).main).toEqual([a, b, c, d]);
  });
});

describe('easy days and new cards', () => {
  // NOW is a Friday (weekday 4)
  const cards = Array.from({ length: 12 }, (_, i) => makeCard({ position: i + 1 }));
  const newCount = (over) =>
    buildQueue(ctx(cards, { configFor: () => ({ ...config, newPerDay: 10, ...over }) }), 1).counts
      .new;

  it('cuts the new-card limit on reduced and minimum days when enabled', () => {
    const friday = (level) => [1, 1, 1, 1, level, 1, 1];
    expect(newCount({ easyDays: friday(0.5) })).toBe(10);
    expect(newCount({ easyDays: friday(0.5), easyDaysNewCards: true })).toBe(5);
    expect(newCount({ easyDays: friday(0), easyDaysNewCards: true })).toBe(0);
    expect(newCount({ easyDays: [0, 0, 0, 0, 1, 0, 0], easyDaysNewCards: true })).toBe(10);
  });
});
