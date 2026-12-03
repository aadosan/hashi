/**
 * Load balancer and Easy Days. Port of rslib/src/scheduler/states/load_balancer.rs
 * and fuzz.rs (constrained_fuzz_bounds, minimum_review_fuzz_interval).
 *
 * Instead of a uniform fuzz, a review interval is picked from its fuzz range by a
 * weighted random draw: days with fewer reviews due (in the same preset), shorter
 * intervals, days away from siblings and days that are not "easy days" weigh more.
 * Intervals above 90 days are not balanced (ts-fsrs fuzz applies as before).
 *
 * The chosen interval depends on how many cards are due on other days, which
 * differs between devices, so it is stored in the revlog entry (`fixedIvl`) and
 * replay uses the stored interval instead of recomputing it.
 */

import { dayNumber, DEFAULT_ROLLOVER_HOUR } from './day.js';

export const MAX_LOAD_BALANCE_INTERVAL = 90;
export const LOAD_BALANCE_DAYS = Math.floor(MAX_LOAD_BALANCE_INTERVAL * 1.1);

/** Easy day levels, stored per weekday (Monday first) as in Anki's easy_days_percentages. */
export const EASY_DAY = /** @type {const} */ ({ normal: 1, reduced: 0.5, minimum: 0 });

const SIBLING_STEPS = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5];
const SIBLING_RANGE = [1.0, 0.8, 0.6, 0.4, 0.2, 0.000001, 0.2, 0.4, 0.6, 0.8, 1.0];

const FUZZ_RANGES = [
  { start: 2.5, end: 7.0, factor: 0.15 },
  { start: 7.0, end: 20.0, factor: 0.1 },
  { start: 20.0, end: Number.MAX_VALUE, factor: 0.05 },
];

/** Rust `f32::round`: halves away from zero (intervals are positive). @param {number} x */
const round = (x) => Math.floor(x + 0.5);

/** @param {number} interval */
function fuzzDelta(interval) {
  if (interval < 2.5) return 0;
  return FUZZ_RANGES.reduce(
    (delta, r) => delta + r.factor * Math.max(0, Math.min(interval, r.end) - r.start),
    1,
  );
}

/**
 * Fuzz range [lower, upper] in days, within [minimum, maximum].
 * @param {number} interval
 * @param {number} minimum
 * @param {number} maximum
 * @returns {[number, number]}
 */
export function fuzzBounds(interval, minimum, maximum) {
  minimum = Math.min(minimum, maximum);
  interval = Math.min(Math.max(interval, minimum), maximum);
  const delta = fuzzDelta(interval);
  const clamp = (/** @type {number} */ x) => Math.min(Math.max(x, minimum), maximum);
  const lower = clamp(round(interval - delta));
  let upper = clamp(round(interval + delta));
  if (upper === lower && upper > 2 && upper < maximum) upper = lower + 1;
  return [lower, upper];
}

/**
 * Minimum interval for a passing review, so fuzz never shortens a growing interval.
 * @param {number} interval        new interval before fuzz
 * @param {number} previous        previously scheduled days
 * @param {number} maximum
 */
export function minimumReviewInterval(interval, previous, maximum) {
  const [, upper] = fuzzBounds(interval, 1, maximum);
  if (round(interval) > previous) return previous + 1;
  if (previous <= upper) return previous;
  return 0;
}

/** @param {number} level */
const levelOf = (level) =>
  level === 1 ? 'normal' : level === 0 ? 'minimum' : /** @type {const} */ ('reduced');
const LOAD = { minimum: 0.0001, reduced: 0.5, normal: 1 };

/**
 * Easy-day weight per candidate day: 1, or ~0 for days switched off. A reduced day
 * is switched off only when it already has more than its share of reviews.
 * @param {number[]} easyDays   7 levels, Monday first (empty = all normal)
 * @param {number[]} weekdays   weekday (0 = Monday) of each candidate day
 * @param {number[]} counts     reviews due on each candidate day
 */
export function easyDayModifiers(easyDays, weekdays, counts) {
  const levels = weekdays.map((w) => (easyDays.length === 7 ? levelOf(easyDays[w]) : 'normal'));
  const total = counts.reduce((a, b) => a + b, 0);
  const percents = levels.reduce((a, l) => a + LOAD[l], 0);
  return levels.map((level, i) => {
    if (level !== 'reduced') return LOAD[level];
    const threshold = (total - counts[i]) / (percents - 0.5);
    return counts[i] / 0.5 > threshold ? LOAD.minimum : LOAD.normal;
  });
}

/**
 * @param {number[]} siblingDays  offsets (days from today) with a sibling due
 * @param {number} before
 * @param {number} after
 */
export function siblingModifiers(siblingDays, before, after) {
  const out = new Array(after - before + 1).fill(1);
  for (const day of new Set(siblingDays)) {
    SIBLING_STEPS.forEach((step, i) => {
      const k = day + step - before;
      if (k >= 0 && k < out.length) out[k] *= SIBLING_RANGE[i];
    });
  }
  return out;
}

/** 32-bit string hash (FNV-1a) used to seed the draw. @param {string} s */
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mulberry32: one deterministic number in [0, 1) from a seed. @param {number} seed */
function random01(seed) {
  let t = (seed + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * @typedef {object} BalanceContext
 * @property {(offset: number) => number} countOn    reviews due `offset` days from today (same preset)
 * @property {(offset: number) => number} weekdayOf  weekday (0 = Monday) of that day
 * @property {number[]} easyDays                     7 levels, Monday first
 * @property {number[]} siblingDays                  offsets with a sibling due ([] = ignore siblings)
 * @property {string} seed                           same seed gives the same draw
 */

/**
 * Pick an interval in the fuzz range of `interval`, or null when the interval
 * is not balanced (too long).
 * @param {number} interval
 * @param {number} minimum
 * @param {number} maximum
 * @param {BalanceContext} ctx
 * @returns {number | null}
 */
export function balanceInterval(interval, minimum, maximum, ctx) {
  if (interval > MAX_LOAD_BALANCE_INTERVAL || minimum > MAX_LOAD_BALANCE_INTERVAL) return null;
  const [before, after] = fuzzBounds(interval, minimum, maximum);
  const days = [];
  for (let d = before; d <= after; d++) days.push(d);
  const counts = days.map((d) => ctx.countOn(d));
  const easy = easyDayModifiers(
    ctx.easyDays,
    days.map((d) => ctx.weekdayOf(d)),
    counts,
  );
  const siblings = siblingModifiers(ctx.siblingDays, before, after);
  // an empty day weighs most, but an easy day or a sibling's day still holds it back
  const weights = days.map(
    (d, i) =>
      (counts[i] === 0 ? 1 : (1 / counts[i]) ** 2.15 * (1 / d) ** 3) * siblings[i] * easy[i],
  );
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  let x = random01(hash(ctx.seed)) * total;
  for (let i = 0; i < days.length; i++) {
    x -= weights[i];
    if (x < 0) return days[i];
  }
  return after;
}

/**
 * Plain fuzz: a day in the fuzz range of `interval` picked by `seed`, for
 * intervals the load balancer does not handle or when it is off. The seed is
 * the card and its rep count (as in Anki), so the interval shown on a button is
 * the one the answer gets. Ref: rslib/src/scheduler/states/fuzz.rs.
 * @param {number} interval
 * @param {number} minimum
 * @param {number} maximum
 * @param {string} seed
 */
export function fuzzInterval(interval, minimum, maximum, seed) {
  const [lower, upper] = fuzzBounds(interval, minimum, maximum);
  return lower + Math.floor(random01(hash(seed)) * (upper - lower + 1));
}

/**
 * Review cards due per day, per preset (Anki counts the preset of each card's deck).
 * @param {import('../model/types.js').Card[]} cards
 * @param {(deckId: number) => number} presetOf
 * @param {number} [rollover]
 * @returns {Map<number, Map<number, number>>} preset id -> day -> count
 */
export function dueCounts(cards, presetOf, rollover = DEFAULT_ROLLOVER_HOUR) {
  /** @type {Map<number, Map<number, number>>} */
  const out = new Map();
  for (const c of cards) {
    if (c.state !== 2 || c.suspended) continue;
    const preset = presetOf(c.deckId);
    let days = out.get(preset);
    if (!days) out.set(preset, (days = new Map()));
    const d = dayNumber(c.due, rollover);
    days.set(d, (days.get(d) ?? 0) + 1);
  }
  return out;
}

/**
 * Move a card between days in the counts after an answer.
 * @param {Map<number, Map<number, number>>} counts
 * @param {number} preset
 * @param {import('../model/types.js').Card} before
 * @param {import('../model/types.js').Card} after
 * @param {number} [rollover]
 */
export function moveInCounts(counts, preset, before, after, rollover = DEFAULT_ROLLOVER_HOUR) {
  let days = counts.get(preset);
  if (!days) counts.set(preset, (days = new Map()));
  if (before.state === 2 && !before.suspended) {
    const d = dayNumber(before.due, rollover);
    days.set(d, Math.max(0, (days.get(d) ?? 0) - 1));
  }
  if (after.state === 2 && !after.suspended) {
    const d = dayNumber(after.due, rollover);
    days.set(d, (days.get(d) ?? 0) + 1);
  }
}

/**
 * Load balancer input for one card.
 * @param {object} p
 * @param {Map<number, number> | undefined} p.days   day -> reviews due (the card's preset)
 * @param {number} p.studyNow
 * @param {number} p.realNow     weekdays follow the real calendar (the study clock lags after freezes)
 * @param {number[] | undefined} p.easyDays
 * @param {import('../model/types.js').Card[]} p.siblings  review siblings to keep apart ([] = ignore)
 * @param {number} [p.rollover]
 * @returns {Omit<BalanceContext, 'seed'>}
 */
export function balanceContext({
  days,
  studyNow,
  realNow,
  easyDays,
  siblings,
  rollover = DEFAULT_ROLLOVER_HOUR,
}) {
  const today = dayNumber(studyNow, rollover);
  const realToday = dayNumber(realNow, rollover);
  return {
    countOn: (offset) => days?.get(today + offset) ?? 0,
    weekdayOf: (offset) => weekdayOfDay(realToday + offset),
    easyDays: easyDays ?? [],
    siblingDays: siblings
      .filter((s) => s.state === 2)
      .map((s) => dayNumber(s.due, rollover) - today)
      .filter((o) => o >= 0 && o < LOAD_BALANCE_DAYS),
  };
}

/**
 * Share of the daily new-card limit on a weekday when the preset applies easy
 * days to new cards too (our addition; Anki's easy days affect reviews only):
 * normal 1, reduced 0.5, minimum 0.
 * @param {number[] | undefined} easyDays
 * @param {number} weekday  0 = Monday
 */
export function easyDayNewFactor(easyDays, weekday) {
  if (easyDays?.length !== 7) return 1;
  const level = levelOf(easyDays[weekday]);
  return level === 'normal' ? 1 : level === 'minimum' ? 0 : 0.5;
}

/**
 * Weekday (0 = Monday) of a day index from core/sched/day.js (days since
 * 1970-01-01, a Thursday).
 * @param {number} day
 */
export const weekdayOfDay = (day) => (((day + 3) % 7) + 7) % 7;
