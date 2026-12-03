import { afterEach, describe, expect, it } from 'vitest';
import {
  dayNumber,
  dayStart,
  nextDayStart,
  setTimeZone,
  DAY_MS,
} from '../../../src/core/sched/day.js';

const iso = (/** @type {string} */ s) => Date.parse(s);

afterEach(() => setTimeZone(null));

describe('study days in the collection time zone', () => {
  it('start at 04:00 in Tokyo whatever the device zone', () => {
    setTimeZone('Asia/Tokyo');
    const d28 = Math.floor(iso('2026-10-28T00:00:00Z') / DAY_MS);
    expect(dayNumber(iso('2026-10-28T03:59:00+09:00'))).toBe(d28 - 1);
    expect(dayNumber(iso('2026-10-28T04:00:00+09:00'))).toBe(d28);
    // 08:50 and 10:22 are one study day (UTC changes date at 09:00)
    expect(dayNumber(iso('2026-10-27T08:50:00+09:00'))).toBe(
      dayNumber(iso('2026-10-27T10:22:00+09:00')),
    );
    expect(dayStart(d28)).toBe(iso('2026-10-28T04:00:00+09:00'));
    expect(nextDayStart(iso('2026-10-28T12:00:00+09:00'))).toBe(iso('2026-10-29T04:00:00+09:00'));
  });

  it('follow daylight saving time in Warsaw', () => {
    setTimeZone('Europe/Warsaw');
    // 2026-10-25: clocks go back from 03:00 CEST to 02:00 CET
    const d = dayNumber(iso('2026-10-25T12:00:00+01:00'));
    expect(dayStart(d)).toBe(iso('2026-10-25T04:00:00+01:00'));
    expect(dayStart(d - 1)).toBe(iso('2026-10-24T04:00:00+02:00'));
    expect(dayNumber(iso('2026-10-25T03:59:00+01:00'))).toBe(d - 1);
    expect(dayNumber(iso('2026-10-25T04:00:00+01:00'))).toBe(d);
  });

  it('match the device zone when none is set', () => {
    const t = new Date(2026, 9, 28, 10, 30).getTime();
    const plain = dayNumber(t);
    expect(dayStart(plain)).toBe(new Date(2026, 9, 28, 4).getTime());
    setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(dayNumber(t)).toBe(plain);
    expect(dayStart(plain)).toBe(new Date(2026, 9, 28, 4).getTime());
  });

  it('fall back to the device zone for an unknown zone', () => {
    const t = new Date(2026, 9, 28, 10, 30).getTime();
    const plain = dayNumber(t);
    setTimeZone('Not/AZone');
    expect(dayNumber(t)).toBe(plain);
  });
});
