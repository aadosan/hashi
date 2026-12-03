/**
 * Study clock (SPEC §3.1). Scheduling runs on study time: real time minus the
 * total duration of freeze periods before that moment, including the elapsed
 * part of an active freeze. Pure: the current real time is always passed in.
 */

/**
 * @typedef {object} FreezePeriod
 * @property {number} start       real ms
 * @property {number | null} end  real ms; null while the freeze is active
 */

/**
 * Frozen duration in [-inf, realMs].
 * @param {number} realMs
 * @param {FreezePeriod[]} periods
 */
export function frozenBefore(realMs, periods) {
  let total = 0;
  for (const p of periods) {
    if (p.start >= realMs) continue;
    const end = p.end === null ? realMs : Math.min(p.end, realMs);
    if (end > p.start) total += end - p.start;
  }
  return total;
}

/**
 * Study time for a real moment.
 * @param {number} realMs
 * @param {FreezePeriod[]} periods
 */
export function studyTime(realMs, periods) {
  return realMs - frozenBefore(realMs, periods);
}

/**
 * Earliest real moment whose study time is `studyMs`. An active freeze is
 * treated as ending at `nowReal`, so future study times are projected as if
 * the user unfroze now.
 * @param {number} studyMs
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 */
export function realTime(studyMs, periods, nowReal) {
  const sorted = [...periods].sort((a, b) => a.start - b.start);
  let offset = 0;
  for (const p of sorted) {
    const end = p.end ?? Math.max(nowReal, p.start);
    // study time at the start of this period
    if (studyMs <= p.start - offset) break;
    offset += end - p.start;
  }
  return studyMs + offset;
}

/**
 * True if a freeze is active at `realMs`.
 * @param {number} realMs
 * @param {FreezePeriod[]} periods
 */
export function isFrozen(realMs, periods) {
  return periods.some((p) => p.start <= realMs && (p.end === null || p.end > realMs));
}

/**
 * The currently active freeze, if any.
 * @param {FreezePeriod[]} periods
 */
export function activeFreeze(periods) {
  return periods.find((p) => p.end === null) ?? null;
}

/**
 * Snapshot of the clock for one moment, passed into core/sched functions.
 * @typedef {object} ClockState
 * @property {number} real    real ms
 * @property {number} study   study ms
 * @property {boolean} frozen
 */

/**
 * @param {number} realMs
 * @param {FreezePeriod[]} periods
 * @returns {ClockState}
 */
export function clockAt(realMs, periods) {
  return { real: realMs, study: studyTime(realMs, periods), frozen: isFrozen(realMs, periods) };
}
