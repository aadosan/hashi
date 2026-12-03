import { describe, expect, it } from 'vitest';
import { studyTime, realTime, isFrozen, clockAt } from '../../../src/core/sched/clock.js';
import {
  freeze,
  unfreeze,
  freezeSince,
  defaultAwaySince,
  isLongFreeze,
  inCatchUp,
  FreezeError,
} from '../../../src/core/sched/freeze.js';
import { dayNumber, dayStart } from '../../../src/core/sched/day.js';
import { at, DAY, HOUR } from './helpers.js';

const T0 = at(2026, 3, 1);

describe('study clock', () => {
  it('equals real time without freezes', () => {
    expect(studyTime(T0, [])).toBe(T0);
    expect(isFrozen(T0, [])).toBe(false);
  });

  it('subtracts one closed freeze only after it started', () => {
    const p = [{ start: T0, end: T0 + 3 * DAY }];
    expect(studyTime(T0 - HOUR, p)).toBe(T0 - HOUR);
    expect(studyTime(T0 + DAY, p)).toBe(T0); // inside: clock stands still
    expect(studyTime(T0 + 5 * DAY, p)).toBe(T0 + 2 * DAY);
  });

  it('sums several freezes', () => {
    const p = [
      { start: T0, end: T0 + DAY },
      { start: T0 + 10 * DAY, end: T0 + 12 * DAY },
    ];
    expect(studyTime(T0 + 5 * DAY, p)).toBe(T0 + 4 * DAY);
    expect(studyTime(T0 + 20 * DAY, p)).toBe(T0 + 17 * DAY);
  });

  it('stands still during an active freeze', () => {
    const p = [{ start: T0, end: null }];
    expect(studyTime(T0 + 7 * DAY, p)).toBe(T0);
    expect(isFrozen(T0 + 7 * DAY, p)).toBe(true);
    expect(clockAt(T0 + DAY, p)).toEqual({ real: T0 + DAY, study: T0, frozen: true });
  });

  it('handles a retroactive freeze', () => {
    const lastReview = at(2026, 3, 1, 9);
    const now = at(2026, 3, 11, 12);
    const since = defaultAwaySince(lastReview, now);
    expect(since).toBe(at(2026, 3, 2, 4)); // next day boundary after the last review
    const p = freezeSince([], since, now, lastReview);
    // whole days: 9 days 8 hours become 9 days, so the day still starts at 04:00
    expect(p).toEqual([{ start: since, end: since + 9 * DAY }]);
    expect(studyTime(now, p)).toBe(since + 8 * HOUR);
    expect(dayStart(dayNumber(studyTime(now, p))) - studyTime(now, p)).toBe(-8 * HOUR);
    expect(isFrozen(now, p)).toBe(false);
  });

  it('maps study time back to real time', () => {
    const p = [
      { start: T0, end: T0 + DAY },
      { start: T0 + 10 * DAY, end: null },
    ];
    const now = T0 + 15 * DAY;
    expect(realTime(T0 - HOUR, p, now)).toBe(T0 - HOUR);
    expect(realTime(T0 + 2 * DAY, p, now)).toBe(T0 + 3 * DAY);
    // beyond the active freeze: projected as if unfrozen now
    expect(realTime(T0 + 9 * DAY + HOUR, p, now)).toBe(T0 + 15 * DAY + HOUR);
    for (const r of [T0 - DAY, T0 + 2 * DAY, T0 + 5 * DAY]) {
      expect(realTime(studyTime(r, p), p, now)).toBe(r);
    }
  });
});

describe('freeze operations', () => {
  it('freezes and unfreezes', () => {
    const p1 = freeze([], T0);
    expect(p1).toEqual([{ start: T0, end: null }]);
    expect(() => freeze(p1, T0 + 1)).toThrow(FreezeError);
    expect(unfreeze(p1, T0 + DAY)).toEqual([{ start: T0, end: T0 + DAY }]);
    expect(() => unfreeze([], T0)).toThrow(FreezeError);
  });

  it('unfreezes after whole days so the day still starts at 04:00', () => {
    const start = at(2026, 3, 2, 4);
    const [p] = unfreeze([{ start, end: null }], start + 3 * DAY + 10 * HOUR);
    expect(p).toEqual({ start, end: start + 3 * DAY });
    const later = at(2026, 3, 9, 4); // a real 04:00 is a study-clock 04:00
    expect(dayStart(dayNumber(studyTime(later, [p])))).toBe(studyTime(later, [p]));
    // shorter than a day: nothing skipped
    expect(unfreeze([{ start, end: null }], start + 5 * HOUR)).toEqual([{ start, end: start }]);
  });

  it('rejects a retroactive freeze when reviews exist in the period', () => {
    const now = at(2026, 3, 11);
    const lastReview = at(2026, 3, 5);
    try {
      freezeSince([], at(2026, 3, 2), now, lastReview);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(FreezeError);
      expect(/** @type {FreezeError} */ (e).code).toBe('reviewsInPeriod');
    }
    expect(() => freezeSince([], at(2026, 3, 6), now, lastReview)).not.toThrow();
  });

  it('rejects retroactive freezes in the future or overlapping', () => {
    const now = at(2026, 3, 11);
    expect(() => freezeSince([], now + 1, now, null)).toThrow(/past/);
    const earlier = [{ start: at(2026, 3, 1), end: at(2026, 3, 5) }];
    expect(() => freezeSince(earlier, at(2026, 3, 4), now, null)).toThrow(/Overlaps/);
  });

  it('warns after 14 days', () => {
    expect(isLongFreeze({ start: T0, end: null }, T0 + 14 * DAY)).toBe(false);
    expect(isLongFreeze({ start: T0, end: null }, T0 + 14 * DAY + 1)).toBe(true);
    expect(isLongFreeze(null, T0)).toBe(false);
  });

  it('tracks the catch-up window after unfreeze', () => {
    const p = [{ start: T0, end: T0 + 3 * DAY }];
    expect(inCatchUp(p, T0 + 3 * DAY)).toBe(true);
    expect(inCatchUp(p, T0 + 9 * DAY)).toBe(true);
    expect(inCatchUp(p, T0 + 10 * DAY)).toBe(false);
    expect(inCatchUp(p, T0 + 4 * DAY, 0)).toBe(false);
    expect(inCatchUp([{ start: T0, end: null }], T0 + DAY)).toBe(false);
  });
});

describe('day boundaries', () => {
  it('starts the day at 04:00', () => {
    expect(dayNumber(at(2026, 3, 2, 3, 59))).toBe(dayNumber(at(2026, 3, 1, 12)));
    expect(dayNumber(at(2026, 3, 2, 4))).toBe(dayNumber(at(2026, 3, 1, 12)) + 1);
    expect(dayStart(dayNumber(at(2026, 3, 2, 10)))).toBe(at(2026, 3, 2, 4));
  });
});
