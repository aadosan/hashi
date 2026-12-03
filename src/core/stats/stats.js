/**
 * Statistics v1 (SPEC §12): reviews per day (last 30 days), true retention,
 * cards by state, forecast of due cards for the next 14 days. Pure: the current
 * time is injected.
 *
 * - Reviews per day count every answer (rating 1-4) by the real day it happened.
 * - Days a freeze covered for at least half of the day are marked frozen; the
 *   chart shows them as a gap instead of a zero (SPEC §3.1, §12).
 * - True retention follows Anki's definition: answers to cards in review state
 *   that were not "Again".
 * - The forecast runs on the study clock, where due dates live; overdue cards
 *   count for today.
 */
import { dayNumber, dayStart, DEFAULT_ROLLOVER_HOUR } from '../sched/day.js';
import { studyTime } from '../sched/clock.js';
import { isInterdayLearning } from '../sched/queue.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../sched/clock.js').FreezePeriod} FreezePeriod */

/**
 * @typedef {object} DayBar
 * @property {number} day      day index
 * @property {number} start    real ms at the day's rollover
 * @property {number} count
 * @property {boolean} frozen
 */

/**
 * @typedef {object} Stats
 * @property {DayBar[]} daily                   oldest first, ending today
 * @property {number} reviewsToday
 * @property {number} reviewsTotal              in the window
 * @property {{passed: number, total: number, rate: number | null}} retention
 * @property {{new: number, learning: number, review: number, suspended: number}} states
 * @property {{offset: number, count: number}[]} forecast  offset 0 = today (incl. overdue)
 */

/**
 * Milliseconds of [from, to) covered by freeze periods.
 * @param {number} from
 * @param {number} to
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 */
function frozenWithin(from, to, periods, nowReal) {
  let ms = 0;
  for (const p of periods) {
    const end = p.end ?? nowReal;
    ms += Math.max(0, Math.min(to, end) - Math.max(from, p.start));
  }
  return ms;
}

/**
 * Whether a freeze covered at least half of a study day (SPEC §3.1, §12). Shared
 * by the stats chart and the streak, so both mark the same days.
 * @param {number} day
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 * @param {number} [rolloverHour]
 */
export function isFrozenDay(day, periods, nowReal, rolloverHour = DEFAULT_ROLLOVER_HOUR) {
  const start = dayStart(day, rolloverHour);
  const next = dayStart(day + 1, rolloverHour);
  return frozenWithin(start, Math.min(next, nowReal), periods, nowReal) >= (next - start) / 2;
}

/**
 * @param {{cards: Card[], periods: FreezePeriod[], nowReal: number, rolloverHour?: number,
 *   days?: number, forecastDays?: number}} input
 * @returns {Stats}
 */
export function computeStats({
  cards,
  periods,
  nowReal,
  rolloverHour = DEFAULT_ROLLOVER_HOUR,
  days = 30,
  forecastDays = 14,
}) {
  const today = dayNumber(nowReal, rolloverHour);
  const first = today - days + 1;

  /** @type {DayBar[]} */
  const daily = [];
  for (let d = first; d <= today; d++) {
    const start = dayStart(d, rolloverHour);
    const frozen = isFrozenDay(d, periods, nowReal, rolloverHour);
    daily.push({ day: d, start, count: 0, frozen });
  }

  let passed = 0;
  let total = 0;
  const states = { new: 0, learning: 0, review: 0, suspended: 0 };
  const forecast = Array.from({ length: forecastDays }, (_, offset) => ({ offset, count: 0 }));
  const studyToday = dayNumber(studyTime(nowReal, periods), rolloverHour);

  for (const c of cards) {
    for (const e of c.revlog) {
      if (e.rating === 0) continue;
      const d = dayNumber(e.t, rolloverHour);
      if (d < first || d > today) continue;
      daily[d - first].count++;
      if (e.state === 2) {
        total++;
        if (e.rating > 1) passed++;
      }
    }

    if (c.suspended) states.suspended++;
    else if (c.state === 0) states.new++;
    else if (c.state === 2) states.review++;
    else states.learning++;

    if (c.suspended || c.state === 0) continue;
    // intraday learning is due today by definition; the rest by study day
    const learning = c.state === 1 || c.state === 3;
    const offset =
      learning && !isInterdayLearning(c, rolloverHour)
        ? 0
        : Math.max(0, dayNumber(c.due, rolloverHour) - studyToday);
    if (offset < forecastDays) forecast[offset].count++;
  }

  const reviewsToday = daily[daily.length - 1]?.count ?? 0;
  return {
    daily,
    reviewsToday,
    reviewsTotal: daily.reduce((n, b) => n + b.count, 0),
    retention: { passed, total, rate: total ? passed / total : null },
    states,
    forecast,
  };
}
