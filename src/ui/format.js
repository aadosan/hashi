/**
 * Display formatting for intervals and dates.
 */
import { locale, strings } from '../strings/index.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

/**
 * Short interval like Anki's answer buttons: "<1m", "10m", "3h", "4d", "1.5mo", "2.1y".
 * @param {number} ms
 */
export function formatInterval(ms) {
  const u = strings.intervals.units;
  if (ms < MIN) return strings.intervals.lessThanMinute;
  if (ms < HOUR) return `${Math.round(ms / MIN)}${u.m}`;
  if (ms < DAY) return `${Math.round(ms / HOUR)}${u.h}`;
  if (ms < MONTH) return `${Math.round(ms / DAY)}${u.d}`;
  if (ms < YEAR) return `${trim(ms / MONTH)}${u.mo}`;
  return `${trim(ms / YEAR)}${u.y}`;
}

const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
/** @param {number} n */
const trim = (n) => oneDecimal.format(Math.round(n * 10) / 10);

/**
 * Interval in days for card lists ("12d", "3.2mo").
 * @param {number} days
 */
export function formatDays(days) {
  return formatInterval(days * DAY);
}

/** @param {number} ms */
export function formatDate(ms) {
  return new Date(ms).toLocaleDateString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** @param {number} ms */
export function formatDateTime(ms) {
  return new Date(ms).toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * yyyy-mm-dd for <input type="date"> in local time.
 * @param {number} ms
 */
export function toDateInput(ms) {
  const d = new Date(ms);
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Local midnight-based timestamp from yyyy-mm-dd, at the given hour.
 * @param {string} value
 * @param {number} [hour]
 */
export function fromDateInput(value, hour = 0) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d, hour).getTime();
}
