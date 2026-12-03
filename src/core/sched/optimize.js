/**
 * FSRS parameter optimization: training data from the revlog and the rules for
 * when to optimize automatically. The training itself runs in fsrs-rs on the
 * server (netlify/functions/optimize.mjs), the same optimizer Anki uses.
 *
 * Training data follows rslib/src/scheduler/fsrs/params.rs (reviews_for_fsrs):
 * per card, the answers after the last reset, starting with a learning answer;
 * delta_t is the number of days between answers (0 for the first and for answers
 * on the same day). Days are counted on the study clock, as scheduling does, so
 * frozen time is not mistaken for forgetting time.
 */
import { studyTime } from './clock.js';
import { dayNumber, DAY_MS, DEFAULT_ROLLOVER_HOUR } from './day.js';
import { isReset } from './replay.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('./clock.js').FreezePeriod} FreezePeriod */

export { MIN_REVIEWS_TO_OPTIMIZE } from './params.js';
import { MIN_REVIEWS_TO_OPTIMIZE } from './params.js';
/**
 * Automatic optimization: at most this often, and only after this many new reviews.
 * Half the first-run minimum is enough new data to move the parameters; fewer
 * answers barely change them and every run replays all cards of the preset
 * (writes). Monthly, as Anki suggests for manual optimization.
 */
export const AUTO_OPTIMIZE_DAYS = 30;
export const AUTO_OPTIMIZE_NEW_REVIEWS = 200;

/**
 * Review history of each card as [rating, deltaDays] pairs.
 * @param {Card[]} cards
 * @param {FreezePeriod[]} periods
 * @param {number} [rollover]
 * @returns {Array<Array<[number, number]>>}
 */
export function trainingData(cards, periods, rollover = DEFAULT_ROLLOVER_HOUR) {
  /** @type {Array<Array<[number, number]>>} */
  const out = [];
  for (const card of cards) {
    const entries = [...card.revlog].sort((a, b) => a.t - b.t);
    const lastReset = entries.findLastIndex(isReset);
    const answers = entries.slice(lastReset + 1).filter((e) => e.rating >= 1 && e.rating <= 4);
    // a history that does not start with learning is incomplete (Anki drops it)
    if (answers.length < 2 || answers[0].type !== 0) continue;
    /** @type {Array<[number, number]>} */
    const reviews = [];
    let prevDay = 0;
    for (const [i, e] of answers.entries()) {
      const day = dayNumber(studyTime(e.t, periods), rollover);
      reviews.push([e.rating, i === 0 ? 0 : Math.max(0, day - prevDay)]);
      prevDay = day;
    }
    out.push(reviews);
  }
  return out;
}

/** Number of answers that could train the model (after each card's first). @param {Array<Array<[number, number]>>} data */
export const reviewCount = (data) => data.reduce((n, r) => n + r.length - 1, 0);

/**
 * Answers in the given cards since a moment (real ms), for the automatic trigger.
 * @param {Card[]} cards
 * @param {number} since
 */
export function answersSince(cards, since) {
  let n = 0;
  for (const c of cards) for (const e of c.revlog) if (e.rating > 0 && e.t > since) n++;
  return n;
}

/**
 * Whether a preset is due for automatic optimization.
 * @param {DeckConfig} config
 * @param {Card[]} cards   cards of the decks using the preset
 * @param {number} nowReal
 */
export function shouldAutoOptimize(config, cards, nowReal) {
  if (config.fsrsAutoOptimize === false) return false;
  const last = config.fsrsOptimizedAt ?? 0;
  if (nowReal - last < AUTO_OPTIMIZE_DAYS * DAY_MS) return false;
  const answers = answersSince(cards, last);
  return answers >= (last ? AUTO_OPTIMIZE_NEW_REVIEWS : MIN_REVIEWS_TO_OPTIMIZE);
}
