/**
 * Backlog recovery plan: after a break, spread the overdue reviews over a few
 * days instead of facing them at once (forum proposal "Backlog Recovery
 * Planner", forums.ankiweb.net/t/70487). Pure; the time is injected.
 *
 * While a plan runs, today's review cap is
 *   ceil((reviews due now + reviews done today) / days left),
 * so it corrects itself as new reviews come due; the most forgotten cards come
 * first (lowest retrievability, as in catch-up) and new cards wait. The plan
 * ends after its last day, or earlier once nothing overdue is left.
 */
import { dayNumber } from './day.js';
import { studyTime } from './clock.js';
import { classify, LEARN_AHEAD_MS } from './queue.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('./clock.js').FreezePeriod} FreezePeriod */

/**
 * @typedef {object} RecoveryPlan
 * @property {number} startDay  study-clock day the plan began
 * @property {number} days      length of the plan in days
 * @property {number} backlog   overdue reviews when it began (for display)
 */

/**
 * Plan lengths offered to the user: from half a week to two weeks. New cards wait
 * while a plan runs, so a longer plan would stop learning new words for too long;
 * a backlog that needs more than two weeks is better handled by a freeze
 * ("I was away since") plus catch-up order.
 */
export const RECOVERY_DAYS = [3, 5, 7, 14];
/**
 * A backlog is worth a plan from this many overdue reviews (fewer are about one
 * session; a plan would only hold new cards back)...
 */
export const RECOVERY_MIN_OVERDUE = 40;
/**
 * ...and only when it is this many times the usual daily reviews: a backlog of
 * less than two normal days is caught up by one longer day.
 */
export const RECOVERY_DAILY_FACTOR = 2;
/** The usual daily reviews: the last 30 days, long enough to smooth out weekends. */
const AVERAGE_DAYS = 30;

/**
 * Reviews waiting now: due today, and overdue (due before today).
 * @param {Card[]} cards
 * @param {number} study  study-clock now
 * @param {number} rollover
 */
export function reviewBacklog(cards, study, rollover) {
  const today = dayNumber(study, rollover);
  let due = 0;
  let overdue = 0;
  for (const c of cards) {
    if (classify(c, study, today, rollover, LEARN_AHEAD_MS) !== 'review') continue;
    due++;
    if (dayNumber(c.due, rollover) < today) overdue++;
  }
  return { due, overdue };
}

/**
 * Average reviews (answers of review cards) per day over the last 30 real days.
 * @param {Card[]} cards
 * @param {number} realNow
 */
export function averageDailyReviews(cards, realNow) {
  const since = realNow - AVERAGE_DAYS * 86_400_000;
  let n = 0;
  for (const c of cards)
    for (const e of c.revlog) if (e.rating > 0 && e.state === 2 && e.t >= since) n++;
  return n / AVERAGE_DAYS;
}

/**
 * Should the app offer a plan?
 * @param {{overdue: number}} backlog
 * @param {number} averageDaily
 */
export function shouldOfferRecovery(backlog, averageDaily) {
  return (
    backlog.overdue >= RECOVERY_MIN_OVERDUE &&
    backlog.overdue >= RECOVERY_DAILY_FACTOR * Math.max(averageDaily, 1)
  );
}

/**
 * Reviews answered today (study-clock day), across all decks.
 * @param {Card[]} cards
 * @param {FreezePeriod[]} periods
 * @param {number} today
 * @param {number} rollover
 */
export function reviewsDoneToday(cards, periods, today, rollover) {
  let n = 0;
  for (const c of cards)
    for (const e of c.revlog)
      if (e.rating > 0 && e.state === 2 && dayNumber(studyTime(e.t, periods), rollover) === today)
        n++;
  return n;
}

/**
 * Today's limits from a plan, or null when no plan runs (also when it is over:
 * the caller clears `settings.recovery` then, see collection.recoveryInfo).
 * @param {RecoveryPlan | null | undefined} plan
 * @param {Card[]} cards  all cards
 * @param {FreezePeriod[]} periods
 * @param {number} study  study-clock now
 * @param {number} rollover
 * @returns {{reviewCap: number, done: number, left: number, day: number, days: number, noNew: true} | null}
 */
export function recoveryLimits(plan, cards, periods, study, rollover) {
  if (!plan) return null;
  const today = dayNumber(study, rollover);
  const end = plan.startDay + plan.days;
  if (today < plan.startDay || today >= end) return null;
  const { due, overdue } = reviewBacklog(cards, study, rollover);
  // caught up early: from the next day on, nothing overdue is left
  if (today > plan.startDay && overdue === 0) return null;
  const done = reviewsDoneToday(cards, periods, today, rollover);
  const reviewCap = Math.ceil((due + done) / (end - today));
  return {
    reviewCap,
    done,
    // reviews still allowed today, across all decks
    left: Math.max(0, reviewCap - done),
    day: today - plan.startDay + 1,
    days: plan.days,
    noNew: true,
  };
}
