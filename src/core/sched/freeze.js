/**
 * Freeze / unfreeze operations (SPEC §3.1). All functions are pure and return
 * a new list of periods; callers persist it in settings.
 */
import { activeFreeze } from './clock.js';
import { DAY_MS, nextDayStart, DEFAULT_ROLLOVER_HOUR } from './day.js';

/** @typedef {import('./clock.js').FreezePeriod} FreezePeriod */

export const LONG_FREEZE_WARNING_MS = 14 * DAY_MS;
export const DEFAULT_CATCH_UP_DAYS = 7;

export class FreezeError extends Error {
  /**
   * @param {string} message
   * @param {'alreadyFrozen' | 'notFrozen' | 'inFuture' | 'reviewsInPeriod' | 'overlaps'} code
   */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/**
 * Start a freeze now.
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 * @returns {FreezePeriod[]}
 */
export function freeze(periods, nowReal) {
  if (activeFreeze(periods)) throw new FreezeError('Already frozen', 'alreadyFrozen');
  return [...periods, { start: nowReal, end: null }];
}

/**
 * End of a freeze that lasts whole days: `end` moved back to the last full day.
 * The day cutoff runs on the study clock, so a freeze of 3 days and 11 hours
 * would move the 04:00 rollover to 15:00 real time for good; whole days keep
 * it at 04:00. Nothing is due during a freeze, so the cut-off part is just
 * time that counts again; a freeze shorter than a day skips nothing.
 * @param {number} start
 * @param {number} end
 */
export function wholeDaysEnd(start, end) {
  return start + Math.floor(Math.max(0, end - start) / DAY_MS) * DAY_MS;
}

/**
 * End the active freeze now (rounded down to whole days, wholeDaysEnd).
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 * @returns {FreezePeriod[]}
 */
export function unfreeze(periods, nowReal) {
  if (!activeFreeze(periods)) throw new FreezeError('Not frozen', 'notFrozen');
  return periods.map((p) =>
    p.end === null ? { start: p.start, end: wholeDaysEnd(p.start, nowReal) } : p,
  );
}

/**
 * Default start for "I was away since": the day after the last review.
 * @param {number | null} lastReviewReal  real ms of the newest revlog entry
 * @param {number} nowReal
 * @param {number} [rolloverHour]
 */
export function defaultAwaySince(lastReviewReal, nowReal, rolloverHour = DEFAULT_ROLLOVER_HOUR) {
  if (lastReviewReal === null) return nowReal;
  return Math.min(nextDayStart(lastReviewReal, rolloverHour), nowReal);
}

/**
 * Retroactive freeze from `startReal` until now (whole days, wholeDaysEnd). Rejected when any review
 * happened in that period or it overlaps an existing freeze.
 * @param {FreezePeriod[]} periods
 * @param {number} startReal
 * @param {number} nowReal
 * @param {number | null} lastReviewReal real ms of the newest revlog entry (any card)
 * @returns {FreezePeriod[]}
 */
export function freezeSince(periods, startReal, nowReal, lastReviewReal) {
  if (activeFreeze(periods)) throw new FreezeError('Already frozen', 'alreadyFrozen');
  if (startReal >= nowReal) throw new FreezeError('Start must be in the past', 'inFuture');
  if (lastReviewReal !== null && lastReviewReal >= startReal) {
    throw new FreezeError('There are reviews in this period', 'reviewsInPeriod');
  }
  if (periods.some((p) => p.end !== null && p.end > startReal)) {
    throw new FreezeError('Overlaps an earlier freeze', 'overlaps');
  }
  return [...periods, { start: startReal, end: wholeDaysEnd(startReal, nowReal) }];
}

/**
 * Length of a period (an active one is measured until now).
 * @param {FreezePeriod} period
 * @param {number} nowReal
 */
export function freezeLength(period, nowReal) {
  return (period.end ?? nowReal) - period.start;
}

/**
 * True when the active (or given) freeze exceeds 14 days.
 * @param {FreezePeriod | null} period
 * @param {number} nowReal
 */
export function isLongFreeze(period, nowReal) {
  return period !== null && freezeLength(period, nowReal) > LONG_FREEZE_WARNING_MS;
}

/**
 * True during the catch-up window after the most recent freeze ended.
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 * @param {number} [catchUpDays]
 */
export function inCatchUp(periods, nowReal, catchUpDays = DEFAULT_CATCH_UP_DAYS) {
  if (activeFreeze(periods) || periods.length === 0 || catchUpDays <= 0) return false;
  const lastEnd = Math.max(...periods.map((p) => /** @type {number} */ (p.end)));
  return nowReal >= lastEnd && nowReal - lastEnd < catchUpDays * DAY_MS;
}
