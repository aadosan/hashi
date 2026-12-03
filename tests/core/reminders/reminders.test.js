import { describe, expect, it } from 'vitest';
import {
  activeHour,
  DEFAULT_SETTINGS,
  FORECAST_DAYS,
  decide,
  localParts,
  milestone,
  normalizeSettings,
  dayOfDate,
  streakAt,
  studyDateKey,
} from '../../../src/core/reminders/reminders.js';
import { computeForecast } from '../../../src/core/reminders/forecast.js';
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from '../../../src/core/sched/day.js';
import { config, DAY, HOUR, makeCard, reviewCard } from '../sched/helpers.js';

const WARSAW = 'Europe/Warsaw';
/** UTC instant from a Warsaw wall-clock time in October (CEST, UTC+2). */
const warsaw = (/** @type {number} */ day, /** @type {number} */ hour) =>
  Date.UTC(2026, 9, day, hour - 2);

const on = {
  enabled: true,
  days: [2], // Tuesday
  hours: [18],
  condition: 'due',
  lang: 'pl',
  timeZone: WARSAW,
};
// 2026-10-13 is a Tuesday
const TUESDAY = '2026-10-13';
const forecast = (/** @type {object} */ counts) => ({
  computedAt: 0,
  days: { [TUESDAY]: { new: 0, learn: 0, review: 0, ...counts } },
});

describe('reminder settings', () => {
  it('fills defaults and drops invalid values', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({
        days: [3, 9, 1, 1, 'x'],
        hour: 25,
        condition: 'x',
        lang: 'de',
        timeZone: 'Mars/Base',
      }),
    ).toEqual({ ...DEFAULT_SETTINGS, days: [1, 3] });
    expect(normalizeSettings({ hours: [20, 7, 14, 7, 24] }).hours).toEqual([7, 14, 20]);
  });

  it('reads a single hour saved before several hours existed', () => {
    expect(normalizeSettings({ hour: 9 }).hours).toEqual([9]);
  });

  it('reads date, weekday and hour in the time zone, across DST', () => {
    expect(localParts(warsaw(13, 18), WARSAW)).toEqual({ dateKey: TUESDAY, weekday: 2, hour: 18 });
    // 2026-10-25: clocks go back, 18:00 CET is 17:00 UTC
    expect(localParts(Date.UTC(2026, 9, 25, 17), WARSAW).hour).toBe(18);
    expect(localParts(warsaw(13, 18), 'Asia/Tokyo')).toEqual({
      dateKey: '2026-10-14',
      weekday: 3,
      hour: 1,
    });
  });
});

describe('activeHour', () => {
  it('opens a window of up to 3 hours, cut short by the next chosen hour', () => {
    const hours = [7, 8, 14, 20];
    expect([6, 7, 8, 9, 10, 11, 14, 16, 17, 20, 22, 23].map((h) => activeHour(hours, h))).toEqual([
      null,
      7,
      8,
      8,
      8,
      null,
      14,
      14,
      null,
      20,
      20,
      null,
    ]);
  });
});

describe('decide', () => {
  const base = { settings: on, forecast: forecast({ review: 5 }), lastSent: null };

  it('sends within the 3-hour window on a chosen day, once a day', () => {
    expect(decide({ ...base, now: warsaw(13, 18) })).toEqual({
      send: true,
      dateKey: TUESDAY,
      slot: `${TUESDAY}@18`,
      counts: { new: 0, learn: 0, review: 5 },
      kind: 'regular',
      streak: null,
    });
    expect(decide({ ...base, now: warsaw(13, 20) }).send).toBe(true);
    expect(decide({ ...base, now: warsaw(13, 21) })).toMatchObject({ reason: 'not-this-hour' });
    expect(decide({ ...base, now: warsaw(13, 17) })).toMatchObject({ reason: 'not-this-hour' });
    expect(decide({ ...base, now: warsaw(14, 18) })).toMatchObject({ reason: 'not-this-day' });
    expect(decide({ ...base, now: warsaw(13, 19), lastSent: `${TUESDAY}@18` })).toMatchObject({
      reason: 'already-sent',
    });
    expect(
      decide({ ...base, settings: { ...on, enabled: false }, now: warsaw(13, 18) }),
    ).toMatchObject({ reason: 'disabled' });
  });

  it('sends once per chosen hour, with the counts of that hour', () => {
    const settings = { ...on, hours: [7, 14, 20] };
    const f = {
      ...forecast({ review: 5 }),
      slots: {
        [`${TUESDAY}@07`]: { new: 0, learn: 0, review: 5 },
        [`${TUESDAY}@14`]: { new: 0, learn: 0, review: 0 },
        [`${TUESDAY}@20`]: { new: 0, learn: 2, review: 0 },
      },
    };
    const at = (/** @type {number} */ h, /** @type {string | null} */ lastSent) =>
      decide({ settings, forecast: f, lastSent, now: warsaw(13, h) });
    expect(at(7, null)).toMatchObject({ send: true, slot: `${TUESDAY}@07` });
    expect(at(8, `${TUESDAY}@07`)).toMatchObject({ reason: 'already-sent' });
    // studied everything in the morning
    expect(at(14, `${TUESDAY}@07`)).toMatchObject({ reason: 'nothing-due' });
    // learning cards came due again by the evening
    expect(at(20, `${TUESDAY}@07`)).toMatchObject({
      send: true,
      slot: `${TUESDAY}@20`,
      counts: { new: 0, learn: 2, review: 0 },
    });
  });

  it('skips a day with nothing to study, unless set to always', () => {
    const empty = { ...base, forecast: forecast({}), now: warsaw(13, 18) };
    expect(decide(empty)).toMatchObject({ send: false, reason: 'nothing-due' });
    expect(decide({ ...empty, settings: { ...on, condition: 'always' } }).send).toBe(true);
  });

  it('sends without a forecast for the day (the app was not opened for a while)', () => {
    expect(decide({ ...base, forecast: null, now: warsaw(13, 18) })).toEqual({
      send: true,
      dateKey: TUESDAY,
      slot: `${TUESDAY}@18`,
      counts: null,
      kind: 'regular',
      streak: null,
    });
  });
});

describe('computeForecast', () => {
  const now = new Date(2026, 9, 13, 9).getTime();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const input = {
    decks: [{ id: 1, name: 'Default', configId: 1, updatedAt: 0 }],
    configs: [config],
    periods: [],
    catchUpDays: 7,
    hours: [18],
    timeZone,
    now,
  };
  const key = (/** @type {number} */ offset) =>
    localParts(new Date(2026, 9, 13 + offset, 18).getTime(), timeZone).dateKey;

  it('counts cards waiting at the reminder hour on each day', () => {
    const cards = [reviewCard(now - DAY), reviewCard(now + 2 * DAY), makeCard({ position: 1 })];
    const f = computeForecast({ ...input, cards });
    expect(Object.keys(f.days)).toHaveLength(FORECAST_DAYS);
    expect(f.days[key(0)]).toEqual({ new: 1, learn: 0, review: 1 });
    expect(f.days[key(2)]).toEqual({ new: 1, learn: 0, review: 2 });
  });

  it('counts today at every chosen hour', () => {
    // a learning card due at 15:00 today
    const learn = makeCard({
      state: 1,
      due: new Date(2026, 9, 13, 15).getTime(),
      scheduledDays: 0,
      lastReview: now - HOUR,
    });
    const f = computeForecast({ ...input, hours: [7, 14, 20], cards: [learn] });
    const today = key(0);
    expect(f.slots?.[`${today}@14`]).toEqual({ new: 0, learn: 0, review: 0 });
    expect(f.slots?.[`${today}@20`]).toEqual({ new: 0, learn: 1, review: 0 });
  });

  it('follows a backlog recovery plan: capped reviews, no new cards', () => {
    // 30 overdue reviews and a new card; a 3-day plan starting today
    const cards = [
      ...Array.from({ length: 30 }, (_, i) => reviewCard(now - (i + 1) * DAY)),
      makeCard({ position: 1 }),
    ];
    const startDay = dayNumber(now, DEFAULT_ROLLOVER_HOUR);
    const f = computeForecast({
      ...input,
      cards,
      recovery: { startDay, days: 3, backlog: 30 },
    });
    expect(f.days[key(0)]).toEqual({ new: 0, learn: 0, review: 10 });
    // tomorrow, with no study: all 30 over the 2 days left
    expect(f.days[key(1)]).toEqual({ new: 0, learn: 0, review: 15 });
    // after the plan, new cards are back
    expect(f.days[key(3)]?.new).toBe(1);
    expect(computeForecast({ ...input, cards }).days[key(0)]).toEqual({
      new: 1,
      learn: 0,
      review: 30,
    });
  });

  it('counts nothing while time is frozen', () => {
    const f = computeForecast({
      ...input,
      cards: [reviewCard(now - DAY)],
      periods: [{ start: now - HOUR, end: null }],
    });
    expect(f.days[key(0)]).toEqual({ new: 0, learn: 0, review: 0 });
  });
});

describe('streak reminders', () => {
  const MONDAY = '2026-10-12';
  /** @param {object} [over] */
  const snap = (over) => ({
    n: 10,
    day: TUESDAY,
    cleared: false,
    frozen: false,
    secPerCard: 8,
    ...over,
  });
  /** @param {object} counts @param {object} [streak] */
  const fc = (counts, streak) => ({
    ...forecast(counts),
    slots: {
      [`${TUESDAY}@20`]: { new: 0, learn: 0, review: 0, ...counts },
      [`${TUESDAY}@18`]: { new: 0, learn: 0, review: 0, ...counts },
    },
    streak: snap(streak),
  });

  it('normalizes tone and rescueHour', () => {
    expect(normalizeSettings({})).toMatchObject({ tone: 'ambitious', rescueHour: 20 });
    expect(normalizeSettings({ tone: 'calm', rescueHour: 21 })).toMatchObject({
      tone: 'calm',
      rescueHour: 21,
    });
    expect(normalizeSettings({ tone: 'x', rescueHour: 2 })).toMatchObject({
      tone: 'ambitious',
      rescueHour: 20,
    });
  });

  it('studyDateKey before 04:00 is the previous date', () => {
    expect(studyDateKey(warsaw(14, 3), WARSAW)).toBe(TUESDAY);
    expect(studyDateKey(warsaw(14, 5), WARSAW)).toBe('2026-10-14');
  });

  it('streakAt reads the snapshot of today or a cleared / frozen yesterday', () => {
    expect(streakAt(snap(), TUESDAY)).toEqual({ n: 10, cleared: false, frozen: false });
    expect(streakAt(snap({ day: MONDAY, cleared: true }), TUESDAY)).toEqual({
      n: 10,
      cleared: false,
      frozen: false,
    });
    // frozen yesterday and not heard of since: the freeze probably goes on
    expect(streakAt(snap({ day: MONDAY, frozen: true }), TUESDAY)).toBeNull();
    expect(streakAt(snap({ day: MONDAY }), TUESDAY)).toBeNull();
    expect(streakAt(snap({ day: '2026-10-11', cleared: true }), TUESDAY)).toBeNull();
    expect(streakAt(undefined, TUESDAY)).toBeNull();
  });

  it('sends the rescue at the rescue hour on any weekday', () => {
    const settings = { ...on, days: [5] }; // Friday only
    const d = decide({
      now: warsaw(13, 20),
      settings,
      forecast: fc({ review: 3 }),
      lastSent: null,
    });
    expect(d).toMatchObject({
      send: true,
      kind: 'rescue',
      slot: `${TUESDAY}@20`,
      streak: { n: 10, cleared: false },
    });
  });

  it('no rescue when cleared, frozen, short, calm or already sent', () => {
    const at = { now: warsaw(13, 20), settings: { ...on, days: [5] }, lastSent: null };
    expect(decide({ ...at, forecast: fc({ review: 3 }, { cleared: true }) }).send).toBe(false);
    expect(decide({ ...at, forecast: fc({ review: 3 }, { frozen: true }) }).send).toBe(false);
    expect(decide({ ...at, forecast: fc({ review: 3 }, { n: 2 }) }).send).toBe(false);
    expect(
      decide({ ...at, settings: { ...at.settings, tone: 'calm' }, forecast: fc({ review: 3 }) })
        .send,
    ).toBe(false);
    expect(decide({ ...at, lastSent: `${TUESDAY}@20`, forecast: fc({ review: 3 }) }).send).toBe(
      false,
    );
  });

  it('rescue wins over a regular reminder in the same hour', () => {
    const settings = { ...on, hours: [20] };
    const d = decide({
      now: warsaw(13, 20),
      settings,
      forecast: fc({ review: 3 }),
      lastSent: null,
    });
    expect(d).toMatchObject({ send: true, kind: 'rescue', slot: `${TUESDAY}@20` });
  });

  it('regular reminder carries the streak only when ambitious and not cleared', () => {
    const at = { now: warsaw(13, 18), lastSent: null };
    expect(decide({ ...at, settings: on, forecast: fc({ review: 3 }) })).toMatchObject({
      kind: 'regular',
      streak: { n: 10 },
    });
    expect(
      decide({ ...at, settings: on, forecast: fc({ new: 3 }, { cleared: true }) }),
    ).toMatchObject({ send: true, streak: null });
    expect(
      decide({ ...at, settings: { ...on, tone: 'calm' }, forecast: fc({ review: 3 }) }),
    ).toMatchObject({ streak: null });
    expect(decide({ ...at, settings: on, forecast: fc({ review: 3 }, { n: 1 }) })).toMatchObject({
      streak: null,
    });
  });

  it('rescue and a regular reminder in neighbouring hours send once each', () => {
    const settings = { ...on, hours: [19] };
    const f = fc({ review: 3 });
    f.slots[`${TUESDAY}@19`] = { new: 0, learn: 0, review: 3 };
    /** @type {string | null} */
    let lastSent = null;
    const sent = [];
    for (const hour of [19, 20, 21, 22]) {
      const d = decide({ now: warsaw(13, hour), settings, forecast: f, lastSent });
      if (d.send) {
        sent.push(`${hour}:${d.kind}`);
        lastSent = d.slot;
      }
    }
    expect(sent).toEqual(['19:regular', '20:rescue']);
  });

  it('a day cleared on another device silences the rescue', () => {
    const d = decide({
      now: warsaw(13, 20),
      settings: { ...on, days: [5] },
      forecast: fc({ review: 3 }),
      lastSent: null,
      clearedDays: [dayOfDate(TUESDAY)],
    });
    expect(d.send).toBe(false);
  });

  it('reads the study date in the time zone of the snapshot', () => {
    // 23:00 in Warsaw is 06:00 on the 14th in Tokyo
    const d = decide({
      now: warsaw(13, 23),
      settings: { ...on, days: [5], rescueHour: 22 },
      forecast: { computedAt: 0, days: {}, streak: snap({ day: '2026-10-14', tz: 'Asia/Tokyo' }) },
      lastSent: null,
    });
    expect(d).toMatchObject({ send: true, kind: 'rescue' });
  });

  it('dayOfDate matches dayNumber of the study day', () => {
    expect(dayOfDate('1970-01-02')).toBe(1);
  });

  it('counts the study day from the scheduler rollover hour', () => {
    // reminders.js keeps its own copy of 04:00 (no scheduler imports on the server)
    expect(DEFAULT_ROLLOVER_HOUR).toBe(4);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const h of [3, 4, 5]) {
      const ms = new Date(2026, 9, 13, h).getTime();
      expect(dayOfDate(studyDateKey(ms, zone))).toBe(dayNumber(ms));
    }
  });

  it('milestones', () => {
    for (const n of [7, 30, 50, 100, 200, 365, 400, 1000]) expect(milestone(n)).toBe(true);
    for (const n of [0, 8, 99, 300, 366, 450]) expect(milestone(n)).toBe(false);
  });
});

describe('computeForecast rescue slot', () => {
  it('adds a slot for the rescue hour', () => {
    const now = new Date(2026, 9, 13, 9).getTime();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const f = computeForecast({
      cards: [],
      decks: [{ id: 1, name: 'Default', configId: 1, updatedAt: 0 }],
      configs: [config],
      periods: [],
      catchUpDays: 7,
      hours: [18],
      rescueHour: 20,
      timeZone,
      now,
    });
    const today = localParts(now, timeZone).dateKey;
    expect(Object.keys(f.slots ?? {}).sort()).toEqual([`${today}@18`, `${today}@20`]);
  });
});
