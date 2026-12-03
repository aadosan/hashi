/**
 * Study reminders (SPEC §12.1): the rule "send a reminder now?" and the card
 * forecast it reads. Pure and shared: the scheduled Netlify Function decides
 * with it, the settings screen describes and previews with it, so the preview
 * and the real notification cannot drift apart.
 *
 * The server knows nothing about scheduling: the app stores a card forecast
 * (forecast.js) next to the settings. This module has no scheduler imports, so
 * the function bundle stays small.
 */
/**
 * The scheduled function runs hourly in UTC and can start late or skip a run.
 * Each chosen hour has a window of up to 3 hours (the hour, +1, +2), cut short
 * by the next chosen hour; it gives more tries the same day. lastSent holds the
 * last slot ("yyyy-mm-dd@hh") sent, so each slot sends once.
 */
export const WINDOW_HOURS = 3;
export const FORECAST_DAYS = 14;

/** @typedef {'due' | 'always'} ReminderCondition */
/** @typedef {'en' | 'pl' | 'ja'} ReminderLanguage */

/**
 * @typedef {object} ReminderSettings
 * @property {boolean} enabled
 * @property {number[]} days        1 = Monday … 7 = Sunday
 * @property {number[]} hours       0-23 in timeZone, ascending; one reminder each
 * @property {ReminderCondition} condition
 * @property {ReminderLanguage} lang   language of the notification text (the UI language)
 * @property {string} timeZone      IANA zone of the device that saved the settings
 * @property {ReminderTone} tone     ambitious: streak texts and the rescue reminder
 * @property {number} rescueHour     4-23, the evening "save your streak" reminder (ambitious)
 */

/** @typedef {'calm' | 'ambitious'} ReminderTone */

/** @typedef {{new: number, learn: number, review: number}} Counts */

/**
 * @typedef {object} Forecast
 * @property {number} computedAt   real ms
 * @property {Record<string, Counts>} days  by yyyy-mm-dd in the settings time zone, at the first hour
 * @property {Record<string, Counts>} [slots]  today by "yyyy-mm-dd@hh", at each chosen hour
 * @property {StreakSnapshot} [streak]
 */

/**
 * The study streak when the forecast was written (services/streak.js).
 * @typedef {object} StreakSnapshot
 * @property {number} n           current streak (today included when cleared)
 * @property {string} day         study date (studyDateKey) it was computed on
 * @property {boolean} cleared    that day was cleared
 * @property {boolean} frozen     a freeze was active
 * @property {number} secPerCard  median answer time, for "~12 min"
 * @property {string} [tz]        collection time zone the day is counted in (else the settings' zone)
 */

/** @type {ReminderSettings} */
export const DEFAULT_SETTINGS = {
  enabled: false,
  days: [1, 2, 3, 4, 5, 6, 7],
  hours: [18],
  condition: 'due',
  lang: 'en',
  timeZone: 'Europe/Warsaw',
  tone: 'ambitious',
  rescueHour: 20,
};

const LANGS = ['en', 'pl', 'ja'];

/** @param {string} tz */
function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** @param {any} list @param {number} min @param {number} max */
const intSet = (list, min, max) =>
  [...new Set(list.filter((/** @type {any} */ x) => Number.isInteger(x) && x >= min && x <= max))]
    .map(Number)
    .sort((a, b) => a - b);

/**
 * Settings from an untrusted document, with defaults for anything missing or invalid.
 * @param {any} s
 * @returns {ReminderSettings}
 */
export function normalizeSettings(s) {
  const src = s && typeof s === 'object' ? s : {};
  const days = Array.isArray(src.days) ? intSet(src.days, 1, 7) : DEFAULT_SETTINGS.days;
  // before several hours there was one `hour`
  const hours = Array.isArray(src.hours)
    ? intSet(src.hours, 0, 23)
    : Number.isInteger(src.hour) && src.hour >= 0 && src.hour <= 23
      ? [src.hour]
      : DEFAULT_SETTINGS.hours;
  return {
    enabled: src.enabled === true,
    days,
    hours,
    condition: src.condition === 'always' ? 'always' : 'due',
    lang: LANGS.includes(src.lang) ? src.lang : DEFAULT_SETTINGS.lang,
    timeZone:
      typeof src.timeZone === 'string' && validZone(src.timeZone)
        ? src.timeZone
        : DEFAULT_SETTINGS.timeZone,
    tone: src.tone === 'calm' ? 'calm' : 'ambitious',
    // from 04:00: earlier hours belong to the previous study day
    rescueHour:
      Number.isInteger(src.rescueHour) && src.rescueHour >= 4 && src.rescueHour <= 23
        ? src.rescueHour
        : DEFAULT_SETTINGS.rescueHour,
  };
}

/**
 * Date key, weekday (1 = Monday) and hour of a moment in a time zone. Through
 * Intl, not a fixed offset, so daylight saving time is handled.
 * @param {number} ms
 * @param {string} timeZone
 */
export function localParts(ms, timeZone) {
  /** @type {Record<string, string>} */
  const p = {};
  for (const part of new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(ms))
    p[part.type] = part.value;
  return {
    dateKey: `${p.year}-${p.month}-${p.day}`,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1,
    hour: Number(p.hour),
  };
}

/** Study days start at 04:00 (core/sched/day.js DEFAULT_ROLLOVER_HOUR; not imported: no scheduler code here). */
const ROLLOVER_MS = 4 * 3_600_000;

/**
 * The date of the study day a moment belongs to, in a time zone: before 04:00
 * it is still the previous date.
 * @param {number} ms
 * @param {string} timeZone
 */
export const studyDateKey = (ms, timeZone) => localParts(ms - ROLLOVER_MS, timeZone).dateKey;

/** @param {Counts | undefined} c */
export const countsTotal = (c) => (c ? c.new + c.learn + c.review : 0);

/** @param {string} dateKey @param {number} hour */
export const slotKey = (dateKey, hour) => `${dateKey}@${String(hour).padStart(2, '0')}`;

/**
 * Cards waiting at a slot (or on the date), or null when the forecast does not
 * cover it (the app was not opened for FORECAST_DAYS days).
 * @param {Forecast | null | undefined} forecast
 * @param {string} dateKey
 * @param {number} [hour]
 * @returns {Counts | null}
 */
export function countsOn(forecast, dateKey, hour) {
  const c =
    (hour === undefined ? undefined : forecast?.slots?.[slotKey(dateKey, hour)]) ??
    forecast?.days?.[dateKey];
  return c && typeof c === 'object' ? c : null;
}

/**
 * The chosen hour whose window contains `hour`, or null. A window lasts
 * WINDOW_HOURS but ends at the next chosen hour.
 * @param {number[]} hours  ascending
 * @param {number} hour
 */
export function activeHour(hours, hour) {
  for (let i = hours.length - 1; i >= 0; i--) {
    const h = hours[i];
    if (h > hour) continue;
    const end = Math.min(h + WINDOW_HOURS, hours[i + 1] ?? Infinity);
    return hour < end ? h : null;
  }
  return null;
}

/**
 * A streak this long gets the rescue reminder (decision 2026-12-03): after one
 * or two days there is little to lose, and an evening push would only nag.
 */
export const RESCUE_MIN_STREAK = 3;
/** Regular reminders name the streak from this length: "1 day in a row" is not a streak yet. */
export const STREAK_TEXT_MIN = 2;

/** @param {string} dateKey  yyyy-mm-dd @returns {string} the date before */
function previousDate(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * The streak on a study date from the snapshot stored with the forecast. A
 * snapshot of yesterday still holds when yesterday was cleared or frozen;
 * older ones, or a yesterday left undone, mean the streak is gone.
 * @param {StreakSnapshot | null | undefined} snapshot
 * @param {string} dateKey  study date (studyDateKey)
 * @returns {{n: number, cleared: boolean, frozen: boolean} | null}
 */
export function streakAt(snapshot, dateKey) {
  if (!snapshot || typeof snapshot !== 'object' || !Number.isInteger(snapshot.n)) return null;
  if (snapshot.day === dateKey)
    return { n: snapshot.n, cleared: !!snapshot.cleared, frozen: !!snapshot.frozen };
  // a frozen yesterday not heard of since: the freeze probably goes on, so no
  // streak talk (a freeze is ended in the app, which writes a new snapshot)
  if (snapshot.day === previousDate(dateKey) && snapshot.cleared)
    return { n: snapshot.n, cleared: false, frozen: false };
  return null;
}

/**
 * The study date a streak snapshot is compared with: in the collection zone the
 * snapshot was counted in, else the zone of the reminder settings.
 * @param {number} now
 * @param {StreakSnapshot | null | undefined} snap
 * @param {string} fallbackZone
 */
export const streakDate = (now, snap, fallbackZone) =>
  studyDateKey(now, snap?.tz && validZone(snap.tz) ? snap.tz : fallbackZone);

/**
 * Day number (core/sched/day.js dayNumber) of a study date: days since
 * 1970-01-01 of that calendar date, so the server can read meta/streak.
 * @param {string} dateKey  yyyy-mm-dd
 */
export function dayOfDate(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

/**
 * Whether a slot was sent: the last sent slot is this one or a later one of the
 * same date. One lastSent serves the rescue and the regular reminders, whose
 * windows overlap; an earlier slot must not come back after a later one.
 * @param {string | null | undefined} lastSent
 * @param {string} slot
 */
const wasSent = (lastSent, slot) =>
  typeof lastSent === 'string' && lastSent.slice(0, 10) === slot.slice(0, 10) && lastSent >= slot;

/**
 * Streak lengths worth a word in the reminder: 7, 30, 50, 100, 200, 365, then every 100.
 * @param {number} n
 */
export const milestone = (n) =>
  [7, 30, 50, 100, 200, 365].includes(n) || (n > 365 && n % 100 === 0);

/**
 * The main rule. `clearedDays` (meta/streak) overrides a snapshot that says the
 * day is not cleared: another device may have cleared it since.
 * @param {{now: number, settings: any, forecast: Forecast | null | undefined, lastSent?: string | null,
 *   clearedDays?: number[]}} input
 * @returns {{send: false, reason: string} | {send: true, dateKey: string, slot: string,
 *   counts: Counts | null, kind: 'regular' | 'rescue', streak: {n: number, cleared: boolean} | null}}
 */
export function decide({ now, settings, forecast, lastSent, clearedDays = [] }) {
  const s = normalizeSettings(settings);
  if (!s.enabled) return { send: false, reason: 'disabled' };
  const t = localParts(now, s.timeZone);
  const snap = forecast?.streak;
  const studyDate = streakDate(now, snap, s.timeZone);
  const st = s.tone === 'ambitious' ? streakAt(snap, studyDate) : null;
  const cleared = !!st?.cleared || clearedDays.includes(dayOfDate(studyDate));
  const alive = st && !cleared && !st.frozen ? st : null;

  // the evening rescue: every day, while the streak is at stake
  if (alive && alive.n >= RESCUE_MIN_STREAK && activeHour([s.rescueHour], t.hour) !== null) {
    const slot = slotKey(t.dateKey, s.rescueHour);
    if (!wasSent(lastSent, slot))
      return {
        send: true,
        dateKey: t.dateKey,
        slot,
        counts: countsOn(forecast, t.dateKey, s.rescueHour),
        kind: 'rescue',
        streak: { n: alive.n, cleared: false },
      };
  }

  if (!s.days.includes(t.weekday)) return { send: false, reason: 'not-this-day' };
  const hour = activeHour(s.hours, t.hour);
  if (hour === null) return { send: false, reason: 'not-this-hour' };
  const slot = slotKey(t.dateKey, hour);
  if (wasSent(lastSent, slot)) return { send: false, reason: 'already-sent' };
  const counts = countsOn(forecast, t.dateKey, hour);
  // no forecast for today means the app has not been opened for two weeks:
  // there is certainly something to review
  if (s.condition === 'due' && counts && countsTotal(counts) === 0)
    return { send: false, reason: 'nothing-due' };
  const streak = alive && alive.n >= STREAK_TEXT_MIN ? { n: alive.n, cleared: false } : null;
  return { send: true, dateKey: t.dateKey, slot, counts, kind: 'regular', streak };
}
