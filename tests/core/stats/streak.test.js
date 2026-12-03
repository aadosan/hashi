import { describe, expect, it } from 'vitest';
import { streakInfo } from '../../../src/core/stats/streak.js';
import { isFrozenDay } from '../../../src/core/stats/stats.js';
import { dayNumber, dayStart } from '../../../src/core/sched/day.js';
import { at, DAY, HOUR } from '../sched/helpers.js';

const now = at(2026, 12, 3, 15);
const today = dayNumber(now);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('streakInfo', () => {
  it('counts consecutive cleared days ending today', () => {
    const s = streakInfo({ days: range(today - 2, today), periods: [], nowReal: now });
    expect(s).toMatchObject({ current: 3, best: 3, clearedToday: true, frozen: false });
  });

  it('today not cleared yet does not break the streak', () => {
    const s = streakInfo({ days: range(today - 3, today - 1), periods: [], nowReal: now });
    expect(s).toMatchObject({ current: 3, clearedToday: false });
  });

  it('a missed day breaks it', () => {
    const s = streakInfo({ days: [today - 5, today - 4, today - 1], periods: [], nowReal: now });
    expect(s.current).toBe(1);
    expect(s.best).toBe(2);
  });

  it('a missed yesterday ends the streak', () => {
    const s = streakInfo({ days: [today - 3, today - 2], periods: [], nowReal: now });
    expect(s.current).toBe(0);
    expect(s.best).toBe(2);
  });

  it('frozen days are skipped, neither added nor breaking', () => {
    const periods = [{ start: dayStart(today - 2), end: dayStart(today) }];
    const s = streakInfo({ days: [today - 4, today - 3, today], periods, nowReal: now });
    expect(s.current).toBe(3);
    expect(s.best).toBe(3);
  });

  it('an active freeze keeps the streak and is reported', () => {
    const periods = [{ start: dayStart(today - 1), end: null }];
    const s = streakInfo({ days: [today - 3, today - 2], periods, nowReal: now });
    expect(s).toMatchObject({ current: 2, frozen: true, clearedToday: false });
  });

  it('empty days give zeros', () => {
    expect(streakInfo({ days: [], periods: [], nowReal: now })).toEqual({
      current: 0,
      best: 0,
      clearedToday: false,
      frozen: false,
    });
  });

  it('seeded range of 56 days ending yesterday', () => {
    const s = streakInfo({ days: range(today - 56, today - 1), periods: [], nowReal: now });
    expect(s.current).toBe(56);
  });

  it('counts an answer at 02:00 for the previous day', () => {
    expect(dayNumber(at(2026, 12, 3, 2))).toBe(dayNumber(at(2026, 12, 2, 12)));
  });
});

describe('isFrozenDay', () => {
  it('a day covered for at least half is frozen', () => {
    const start = dayStart(today - 1);
    expect(isFrozenDay(today - 1, [{ start: start + 12 * HOUR, end: start + DAY }], now)).toBe(
      true,
    );
    expect(isFrozenDay(today - 1, [{ start: start + 13 * HOUR, end: start + DAY }], now)).toBe(
      false,
    );
  });
});
