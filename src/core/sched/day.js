/**
 * Day boundaries. A study day starts at the rollover hour (04:00 local by
 * default, as in Anki). Inputs are study-clock times (see clock.js).
 *
 * "Local" is the collection's time zone (Settings.timeZone, set once from the
 * first device), so every device counts the same days and replays a revlog to
 * the same state. Until it is set, the device's own zone is used.
 */

export const DAY_MS = 86_400_000;
export const DEFAULT_ROLLOVER_HOUR = 4;
const HOUR_MS = 3_600_000;

/** @type {Intl.DateTimeFormat | null} */
let zoneFormat = null;
/** UTC offset (ms) per quarter hour, for the collection's zone. @type {Map<number, number>} */
const offsets = new Map();

/**
 * The collection's IANA time zone; null (or an unknown zone) uses the device's.
 * @param {string | null | undefined} timeZone
 */
export function setTimeZone(timeZone) {
  offsets.clear();
  zoneFormat = null;
  if (!timeZone) return;
  try {
    zoneFormat = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
  } catch {
    zoneFormat = null;
  }
}

/**
 * Offset of local time from UTC at a moment, in ms (Japan: +9 h).
 * @param {number} ms
 */
function offsetAt(ms) {
  if (!zoneFormat) return -new Date(ms).getTimezoneOffset() * 60_000;
  // zones change offset on a quarter hour at the finest
  const key = Math.floor(ms / 900_000);
  let off = offsets.get(key);
  if (off === undefined) {
    // bounded: a large revlog touches many quarter hours
    if (offsets.size >= 20_000) offsets.clear();
    const p = Object.fromEntries(
      zoneFormat.formatToParts(new Date(key * 900_000)).map((x) => [x.type, x.value]),
    );
    off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - key * 900_000;
    offsets.set(key, off);
  }
  return off;
}

/**
 * Day index for a time: days since 1970-01-01 of the local calendar date,
 * after shifting back by the rollover hour.
 * @param {number} ms
 * @param {number} [rolloverHour]
 */
export function dayNumber(ms, rolloverHour = DEFAULT_ROLLOVER_HOUR) {
  // local wall time first, then back by the rollover hour (03:59 on the night
  // the clocks change still belongs to the day before)
  return Math.floor((ms + offsetAt(ms) - rolloverHour * HOUR_MS) / DAY_MS);
}

/**
 * Start (local rollover time) of a day index.
 * @param {number} day
 * @param {number} [rolloverHour]
 */
export function dayStart(day, rolloverHour = DEFAULT_ROLLOVER_HOUR) {
  if (!zoneFormat) {
    const utc = new Date(day * DAY_MS);
    return new Date(
      utc.getUTCFullYear(),
      utc.getUTCMonth(),
      utc.getUTCDate(),
      rolloverHour,
    ).getTime();
  }
  // local wall time day + rollover, converted with the offset in force then
  const wall = day * DAY_MS + rolloverHour * HOUR_MS;
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return t;
}

/**
 * Start of the next day after `ms`.
 * @param {number} ms
 * @param {number} [rolloverHour]
 */
export function nextDayStart(ms, rolloverHour = DEFAULT_ROLLOVER_HOUR) {
  return dayStart(dayNumber(ms, rolloverHour) + 1, rolloverHour);
}
