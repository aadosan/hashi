/**
 * Card forecast for reminders (SPEC §12.1): how many cards are waiting at the
 * reminder hour on each of the next FORECAST_DAYS days, with the deck-list
 * counts and assuming no study until then. The app recomputes it after studying.
 * A backlog recovery plan caps the reviews and holds new cards back, as in the app.
 */
import { buildDeckTree } from '../model/decks.js';
import { clockAt } from '../sched/clock.js';
import { inCatchUp } from '../sched/freeze.js';
import { totalCounts } from '../sched/queue.js';
import { recoveryLimits } from '../sched/recovery.js';
import { DEFAULT_ROLLOVER_HOUR } from '../sched/day.js';
import { FORECAST_DAYS, localParts, slotKey } from './reminders.js';

/** @typedef {import('./reminders.js').Counts} Counts */
/** @typedef {import('./reminders.js').Forecast} Forecast */

/**
 * Each day at the first chosen hour; today also at every chosen hour (slots),
 * because learning cards come due during the day and studying in the morning
 * empties the morning only. Later days differ little between hours, so they
 * are counted once. Days are local dates of this device; the settings carry
 * this device's zone.
 * @param {{
 *   cards: import('../model/types.js').Card[],
 *   decks: import('../model/types.js').Deck[],
 *   configs: import('../model/types.js').DeckConfig[],
 *   periods: import('../sched/clock.js').FreezePeriod[],
 *   catchUpDays: number,
 *   recovery?: import('../sched/recovery.js').RecoveryPlan | null,
 *   hours: number[],
 *   rescueHour?: number | null,
 *   timeZone: string,
 *   now: number,
 * }} input
 * @returns {Forecast}
 */
export function computeForecast({
  cards,
  decks,
  configs,
  periods,
  catchUpDays,
  recovery = null,
  hours,
  rescueHour = null,
  timeZone,
  now,
}) {
  const tree = buildDeckTree(decks);
  const byId = new Map(configs.map((c) => [c.id, c]));
  const configFor = (/** @type {number} */ id) =>
    /** @type {any} */ (byId.get(tree.byId.get(id)?.configId ?? 1) ?? byId.get(1));
  // a reminder whose hour has passed may still be in its window: count from now
  const countsAt = (/** @type {number} */ at) => {
    const t = Math.max(at, now);
    const study = clockAt(t, periods).study;
    // the plan's cap at that moment: what waits then, spread over the days left
    const plan = recoveryLimits(recovery, cards, periods, study, DEFAULT_ROLLOVER_HOUR);
    return totalCounts({
      cards,
      tree,
      configFor,
      clock: clockAt(t, periods),
      periods,
      catchUp: inCatchUp(periods, t, catchUpDays),
      recovery: plan && { reviewsLeft: plan.left },
    });
  };
  const first = hours.length ? Math.min(...hours) : 0;
  const today = new Date(now);
  const local = (/** @type {number} */ dayOffset, /** @type {number} */ hour) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset, hour).getTime();
  /** @type {Record<string, Counts>} */
  const days = {};
  for (let i = 0; i < FORECAST_DAYS; i++) {
    const at = local(i, first);
    days[localParts(at, timeZone).dateKey] = countsAt(at);
  }
  /** @type {Record<string, Counts>} */
  const slots = {};
  for (const h of new Set(rescueHour === null ? hours : [...hours, rescueHour])) {
    const at = local(0, h);
    slots[slotKey(localParts(at, timeZone).dateKey, h)] = countsAt(at);
  }
  return { computedAt: now, days, slots };
}
