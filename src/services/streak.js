/**
 * Study streak (docs/superpowers/specs/2026-12-03-streak-design.md): marks
 * today as cleared when the reviews of the whole collection are done, and
 * reads the streak for the deck list, stats and reminders.
 *
 * Rule: today counts once there is at least one answer today and the deck
 * list shows no reviews left (`col.totalCounts().review === 0`: deck limits
 * and the recovery plan's cap apply). Learning steps and new cards are not
 * required. Nothing is marked while frozen. Cleared days live in a
 * StreakStore (meta/streak, or this device in local-only mode).
 */
import { streakInfo } from '../core/stats/streak.js';
import { dayNumber } from '../core/sched/day.js';
import { isFrozen } from '../core/sched/clock.js';
import { dayOfDate, studyDateKey } from '../core/reminders/reminders.js';

/** @typedef {import('../core/stats/streak.js').StreakInfo} StreakInfo */
/** @typedef {import('../core/reminders/reminders.js').StreakSnapshot} StreakSnapshot */

/**
 * Answers whose duration sets the time estimate in reminders: about a week of
 * study, so the estimate follows the current pace. The median ignores answers
 * left open; 2-60 s keeps a broken duration from making "~0 min" or "~3 h";
 * 8 s is a typical review time when there is no history yet.
 */
const RECENT_ANSWERS = 200;

/**
 * Median seconds per answer of the most recent answers, 2-60 s, 8 s without any.
 * @param {import('../core/model/types.js').Card[]} cards
 */
export function secondsPerCard(cards) {
  const recent = cards
    .flatMap((c) => c.revlog.filter((e) => e.rating > 0 && e.duration > 0))
    .sort((a, b) => b.t - a.t)
    .slice(0, RECENT_ANSWERS)
    .map((e) => e.duration / 1000)
    .sort((a, b) => a - b);
  if (!recent.length) return 8;
  const mid = recent.length / 2;
  const median = recent.length % 2 ? recent[Math.floor(mid)] : (recent[mid - 1] + recent[mid]) / 2;
  return Math.min(60, Math.max(2, median));
}

/**
 * @param {{
 *   col: import('./collection.js').CollectionService,
 *   store: import('../storage/streak-local.js').StreakStore,
 *   now?: () => number,
 * }} deps
 */
export function createStreakService({ col, store, now = () => col.now() }) {
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const notify = () => listeners.forEach((l) => l());
  /**
   * The cleared days as last read or written. Screens (info) read the store
   * again; check and snapshot use this copy, so hiding the app does not wait
   * for the network before the forecast is written (iOS suspends the page soon).
   * @type {number[] | null}
   */
  let known = null;
  const days = async () => (known ??= await store.read());

  /** @param {number[]} list */
  const infoOf = async (list) =>
    streakInfo({ days: list, periods: (await col.getSettings()).freezePeriods, nowReal: now() });

  /** @returns {Promise<StreakInfo>} */
  async function info() {
    known = await store.read();
    return infoOf(known);
  }

  /**
   * Mark today when it is cleared. True when it was marked by this call.
   * @returns {Promise<boolean>}
   */
  async function check() {
    const t = now();
    const s = await col.getSettings();
    if (isFrozen(t, s.freezePeriods)) return false;
    const today = dayNumber(t);
    if ((await days()).includes(today)) return false;
    const snap = await col.snapshot();
    const answered = snap.cards.some((c) =>
      c.revlog.some((e) => e.rating > 0 && dayNumber(e.t) === today),
    );
    if (!answered || (await col.totalCounts(snap)).review > 0) return false;
    await add([today]);
    return true;
  }

  /** @param {number[]} list */
  async function add(list) {
    known = [...new Set([...(await days()), ...list])].sort((a, b) => a - b);
    await store.add(list);
    notify();
  }

  /**
   * Dev: mark every day from a date (YYYY-MM-DD, a study date) to yesterday as cleared.
   * @param {string} fromIso
   * @returns {Promise<number>} days added
   */
  async function seed(fromIso) {
    const first = dayOfDate(fromIso);
    const today = dayNumber(now());
    const list = [];
    for (let day = first; day < today; day++) list.push(day);
    await add(list);
    return list.length;
  }

  /**
   * The streak for the reminder forecast (core/reminders/reminders.js streakAt).
   * The day is counted in the collection zone (as dayNumber), named in `tz`.
   * @param {import('../core/model/types.js').Card[]} cards  for the answer time
   * @returns {Promise<StreakSnapshot>}
   */
  async function snapshot(cards) {
    const [s, settings] = await Promise.all([infoOf(await days()), col.getSettings()]);
    const tz = settings.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return {
      n: s.current,
      day: studyDateKey(now(), tz),
      tz,
      cleared: s.clearedToday,
      frozen: s.frozen,
      secPerCard: secondsPerCard(cards),
    };
  }

  return {
    info,
    check,
    seed,
    snapshot,
    /** @param {() => void} cb @returns {() => void} */
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

/** @typedef {ReturnType<typeof createStreakService>} StreakService */
