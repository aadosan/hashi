/**
 * Study streak: consecutive cleared study days. Pure, the time is injected.
 *
 * A day is cleared when its reviews were done (services/streak.js marks it);
 * this module only counts. Days are real study days (`dayNumber(real)`, 04:00
 * in the collection zone). A day a freeze covered for at least half
 * (`isFrozenDay`, the same rule as the stats chart) is skipped: it neither
 * adds to the streak nor breaks it. Today does not break the streak until it
 * is over.
 */
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from '../sched/day.js';
import { isFrozen } from '../sched/clock.js';
import { isFrozenDay } from './stats.js';

/** @typedef {import('../sched/clock.js').FreezePeriod} FreezePeriod */

/**
 * @typedef {object} StreakInfo
 * @property {number} current       streak up to today (today included when cleared)
 * @property {number} best
 * @property {boolean} clearedToday
 * @property {boolean} frozen       a freeze is active now
 */

/**
 * @param {{days: number[], periods: FreezePeriod[], nowReal: number, rolloverHour?: number}} input
 * @returns {StreakInfo}
 */
export function streakInfo({ days, periods, nowReal, rolloverHour = DEFAULT_ROLLOVER_HOUR }) {
  const today = dayNumber(nowReal, rolloverHour);
  const cleared = new Set(days.filter((d) => Number.isInteger(d) && d <= today));
  const frozenDay = (/** @type {number} */ d) => isFrozenDay(d, periods, nowReal, rolloverHour);
  const clearedToday = cleared.has(today);

  let current = 0;
  const first = Math.min(...cleared);
  for (let d = clearedToday ? today : today - 1; d >= first; d--) {
    if (cleared.has(d)) current++;
    else if (!frozenDay(d)) break;
  }

  // longest run over the sorted days, frozen gaps bridged
  const sorted = [...cleared].sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  for (let i = 0; i < sorted.length; i++) {
    let bridged = i > 0;
    for (let d = sorted[i - 1] + 1; bridged && d < sorted[i]; d++)
      if (!frozenDay(d)) bridged = false;
    run = bridged ? run + 1 : 1;
    best = Math.max(best, run);
  }

  return {
    current,
    best: Math.max(best, current),
    clearedToday,
    frozen: isFrozen(nowReal, periods),
  };
}
