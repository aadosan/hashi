/**
 * ts-fsrs wrapper. Every time passed to ts-fsrs is on the study clock.
 *
 * Review intervals of answers are picked here, not by ts-fsrs's fuzz: by the load
 * balancer, else by plain fuzz seeded with the card and its rep count (as in Anki),
 * so the interval on a button is the one the answer gets. The revlog keeps it
 * (`fixedIvl`). Replay of older entries without it uses ts-fsrs's fuzz, whose seed
 * is `${review_time}_${reps}_${D*S}` (Alea), the same on every device.
 */
import {
  fsrs,
  createEmptyCard,
  State,
  Rating,
  StrategyMode,
  ConvertStepUnitToMinutes,
} from 'ts-fsrs';
import { DAY_MS, dayNumber } from './day.js';
import {
  balanceInterval,
  fuzzBounds,
  fuzzInterval,
  minimumReviewInterval,
} from './load-balancer.js';
import { capInitialStability } from './params.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../model/types.js').RevlogEntry} RevlogEntry */
/** @typedef {1 | 2 | 3 | 4} Grade */

/** @type {Map<string, ReturnType<typeof fsrs>>} */
const cache = new Map();

/**
 * Optimized FSRS-6 parameters when usable (21 finite numbers), else null (defaults).
 * Initial stabilities are capped (params.js), also for parameters stored before the cap.
 * @param {number[] | undefined} params
 */
export function validParams(params) {
  return Array.isArray(params) && params.length === 21 && params.every(Number.isFinite)
    ? capInitialStability(params)
    : null;
}

/**
 * Learning and relearning steps as in Anki (rslib/src/scheduler/states/steps.rs).
 * Again goes back to the first step and Good to the next one. Hard on the first
 * step waits the average of the first two steps (1.5x a single step, at most a
 * day longer); on a later step it repeats that step. ts-fsrs's own strategy
 * always averages the first two steps.
 * @param {{learning_steps: readonly string[], relearning_steps: readonly string[]}} params
 * @param {number} state  state before the answer
 * @param {number} curStep
 * @returns {Partial<Record<Grade, {scheduled_minutes: number, next_step: number}>>}
 */
export function ankiSteps(params, state, curStep) {
  const steps =
    state === State.Relearning || state === State.Review
      ? params.relearning_steps
      : params.learning_steps;
  const n = steps.length;
  if (n === 0 || curStep >= n) return {};
  const minutes = (/** @type {number} */ i) =>
    ConvertStepUnitToMinutes(/** @type {any} */ (steps[i]));
  const again = { scheduled_minutes: minutes(0), next_step: 0 };
  if (state === State.Review) return { [Rating.Again]: again };
  const first = minutes(0);
  const hard =
    curStep > 0
      ? minutes(curStep)
      : n === 1
        ? Math.min(first * 1.5, first + 1440)
        : (first + minutes(1)) / 2;
  /** @type {Partial<Record<Grade, {scheduled_minutes: number, next_step: number}>>} */
  const out = {
    [Rating.Again]: again,
    [Rating.Hard]: { scheduled_minutes: Math.round(hard), next_step: curStep },
  };
  if (curStep + 1 < n)
    out[Rating.Good] = { scheduled_minutes: minutes(curStep + 1), next_step: curStep + 1 };
  return out;
}

/**
 * ts-fsrs puts a card into Review on a step of a day or more ("1d"). In Anki it
 * stays in (re)learning on that step: Again then starts the steps again, with no
 * lapse, and the next Good ends them.
 * @param {import('ts-fsrs').Card} before  state before the answer
 * @param {import('ts-fsrs').Card} after   ts-fsrs's result
 * @param {Grade} rating
 * @param {Pick<DeckConfig, 'learningSteps' | 'relearningSteps'>} config
 * @returns {import('ts-fsrs').Card}
 */
function onDayStep(before, after, rating, config) {
  if (after.state !== State.Review) return after;
  const step = ankiSteps(
    { learning_steps: config.learningSteps, relearning_steps: config.relearningSteps },
    before.state,
    before.learning_steps || 0,
  )[rating];
  if (!step || step.scheduled_minutes < 1440) return after;
  const relearning = before.state === State.Review || before.state === State.Relearning;
  return {
    ...after,
    state: relearning ? State.Relearning : State.Learning,
    learning_steps: step.next_step,
  };
}

/**
 * Answer a ts-fsrs card: the next state as this app schedules it (Anki's
 * learning steps and day steps). Used by answers and by replay.
 * @param {ReturnType<typeof fsrs>} f
 * @param {import('ts-fsrs').Card} card
 * @param {Date} at
 * @param {Grade} rating
 * @param {Pick<DeckConfig, 'learningSteps' | 'relearningSteps'>} config
 */
export function scheduleAnswer(f, card, at, rating, config) {
  const before = engineCard(card, at);
  return onDayStep(before, f.next(before, at, rating).card, rating, config);
}

/**
 * @param {Pick<DeckConfig, 'desiredRetention' | 'learningSteps' | 'relearningSteps' | 'maximumInterval' | 'fsrsParams'>} config
 * @param {boolean} [fuzz]  false: unfuzzed intervals (input of the load balancer)
 */
export function schedulerFor(config, fuzz = true) {
  const w = validParams(config.fsrsParams);
  const key = JSON.stringify([
    config.desiredRetention,
    config.learningSteps,
    config.relearningSteps,
    config.maximumInterval,
    fuzz,
    w,
  ]);
  let f = cache.get(key);
  if (!f) {
    f = fsrs({
      ...(w ? { w } : {}),
      request_retention: config.desiredRetention,
      maximum_interval: config.maximumInterval,
      enable_fuzz: fuzz,
      enable_short_term: true,
      learning_steps: /** @type {any} */ (config.learningSteps),
      relearning_steps: /** @type {any} */ (config.relearningSteps),
    });
    f.useStrategy(StrategyMode.LEARNING_STEPS, /** @type {any} */ (ankiSteps));
    cache.set(key, f);
  }
  return f;
}

/**
 * Scheduling fields of a fresh card.
 * @param {number} studyNow
 */
export function newCardState(studyNow) {
  return fromFsrs(createEmptyCard(new Date(studyNow)));
}

/**
 * The card as ts-fsrs should see it at `now`. ts-fsrs counts elapsed days by UTC
 * calendar date (dateDiffInDays), so in Japan its day starts at 09:00 and two
 * answers at 08:50 and 10:22 count as a review one day later. Days here start at
 * the rollover hour in local time, as in Anki (day.js). ts-fsrs uses last_review
 * only for that count, so it gets the same time of day, whole study days before
 * `now`.
 * @param {import('ts-fsrs').Card} card
 * @param {Date} now
 * @returns {import('ts-fsrs').Card}
 */
export function engineCard(card, now) {
  if (!card.last_review) return card;
  const days = Math.max(0, dayNumber(now.getTime()) - dayNumber(card.last_review.getTime()));
  return { ...card, last_review: new Date(now.getTime() - days * DAY_MS) };
}

/**
 * Step index of a card in a state. A day-long learning step (e.g. "1d") moves the
 * card to Review in ts-fsrs but keeps its step index; ts-fsrs then reads it as a
 * relearning step and skips relearning on Again. A review card has no step yet.
 * @param {number} state
 * @param {number} step
 */
export const stepFor = (state, step) => (state === State.Review ? 0 : step);

/**
 * @param {Card} card
 * @returns {import('ts-fsrs').Card}
 */
export function toFsrs(card) {
  return {
    due: new Date(card.due),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: 0,
    scheduled_days: card.scheduledDays,
    learning_steps: stepFor(card.state, card.learningSteps),
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.lastReview === null ? undefined : new Date(card.lastReview),
  };
}

/**
 * @param {import('ts-fsrs').Card} c
 * @returns {Pick<Card, 'state' | 'due' | 'stability' | 'difficulty' | 'scheduledDays' | 'learningSteps' | 'reps' | 'lapses' | 'lastReview'>}
 */
export function fromFsrs(c) {
  return {
    state: /** @type {Card['state']} */ (c.state),
    due: c.due.getTime(),
    stability: c.stability,
    difficulty: c.difficulty,
    scheduledDays: c.scheduled_days,
    learningSteps: stepFor(c.state, c.learning_steps),
    reps: c.reps,
    lapses: c.lapses,
    lastReview: c.last_review ? c.last_review.getTime() : null,
  };
}

/**
 * Anki interval convention: days if >= 1 day, else negative seconds.
 * @param {number} state  FSRS state after the answer
 * @param {number} dueMs
 * @param {number} nowMs
 * @param {number} scheduledDays
 */
function ankiIvl(state, dueMs, nowMs, scheduledDays) {
  if (state === State.Review) return scheduledDays;
  return -Math.max(0, Math.round((dueMs - nowMs) / 1000));
}

/** @param {number} state */
const revlogType = (state) => (state === State.Review ? 1 : state === State.Relearning ? 2 : 0);

/**
 * @typedef {Omit<import('./load-balancer.js').BalanceContext, 'seed'>} Balance
 *   load balancer input for one card; null schedules with plain fuzz
 */

/**
 * Raw (unfuzzed) next state for every rating, with Anki's learning and day steps.
 * @param {import('ts-fsrs').Card} card
 * @param {Date} at
 * @param {DeckConfig} config
 * @returns {Record<Grade, import('ts-fsrs').Card>}
 */
function rawStates(card, at, config) {
  const before = engineCard(card, at);
  const raw = schedulerFor(config, false).repeat(before, at);
  return {
    1: onDayStep(before, raw[1].card, 1, config),
    2: onDayStep(before, raw[2].card, 2, config),
    3: onDayStep(before, raw[3].card, 3, config),
    4: onDayStep(before, raw[4].card, 4, config),
  };
}

/**
 * Lowest interval an answer that ends in review may get: one day; for a passing
 * answer to a review card at least the previous interval when it grows, and
 * Hard < Good < Easy (port of Anki's passing_fsrs_review_intervals).
 * @param {number} rating
 * @param {number} interval      raw interval of this rating
 * @param {import('ts-fsrs').Card} card  state before the answer
 * @param {number} previous      picked interval of the rating below (0 for none)
 * @param {number} max
 */
function minimumFor(rating, interval, card, previous, max) {
  if (rating === 1) return 1;
  const growing =
    card.state === State.Review ? minimumReviewInterval(interval, card.scheduled_days, max) : 1;
  return Math.max(1, growing, previous + 1);
}

/**
 * Next state for every rating. Answers that end in the review state get their
 * interval from the load balancer, else from plain fuzz, seeded by the card and
 * its rep count; the revlog keeps it (`fixedIvl`).
 * @param {Card} card
 * @param {number} studyNow
 * @param {DeckConfig} config
 * @param {Balance | null} [balance]
 * @returns {Record<Grade, {card: import('ts-fsrs').Card, fixedIvl: boolean}>}
 */
export function nextStates(card, studyNow, config, balance = null) {
  const now = new Date(studyNow);
  const before = toFsrs(card);
  const raw = rawStates(before, now, config);
  const max = config.maximumInterval;
  /** @type {Partial<Record<Grade, {card: import('ts-fsrs').Card, fixedIvl: boolean}>>} */
  const out = {};
  let previous = 0;
  for (const r of /** @type {const} */ ([1, 2, 3, 4])) {
    const c = raw[r];
    if (c.state !== State.Review) {
      out[r] = { card: c, fixedIvl: false };
      continue;
    }
    const interval = c.scheduled_days;
    const minimum = minimumFor(r, interval, before, previous, max);
    const seed = `${card.id}_${card.reps}_${r}`;
    const days =
      (r > 1 && balance ? balanceInterval(interval, minimum, max, { ...balance, seed }) : null) ??
      fuzzInterval(interval, minimum, max, seed);
    out[r] = {
      card: { ...c, scheduled_days: days, due: new Date(studyNow + days * DAY_MS) },
      fixedIvl: true,
    };
    if (r > 1) previous = days;
  }
  return /** @type {Record<Grade, {card: import('ts-fsrs').Card, fixedIvl: boolean}>} */ (out);
}

/**
 * Days nextStates could pick for an answer that ends in review (load balancer or
 * plain fuzz), or null when it does not end in review. Lower ratings' picks raise
 * the minimum, so the range spans their lowest to their highest possible pick (a
 * superset). Replay keeps a stored interval only inside it, so new parameters
 * still move cards whose interval no longer fits.
 * @param {import('ts-fsrs').Card} card  state before the answer
 * @param {Date} at                      study time
 * @param {Grade} rating
 * @param {DeckConfig} config
 * @returns {[number, number] | null}
 */
export function balancedRange(card, at, rating, config) {
  const raw = rawStates(card, at, config);
  const max = config.maximumInterval;
  if (rating === 1) {
    if (raw[1].state !== State.Review) return null;
    return fuzzBounds(raw[1].scheduled_days, 1, max);
  }
  let low = 0;
  let high = 0;
  for (const r of /** @type {const} */ ([2, 3, 4])) {
    const c = raw[r];
    if (c.state !== State.Review) continue;
    const interval = c.scheduled_days;
    low = fuzzBounds(interval, minimumFor(r, interval, card, low, max), max)[0];
    high = fuzzBounds(interval, minimumFor(r, interval, card, high, max), max)[1];
    if (r === rating) return [low, high];
  }
  return null;
}

/**
 * Answer a card.
 * @param {Card} card
 * @param {Grade} rating
 * @param {{real: number, study: number}} at   answer time on both clocks
 * @param {DeckConfig} config
 * @param {number} durationMs
 * @param {Balance | null} [balance]
 * @returns {{next: ReturnType<typeof fromFsrs>, entry: RevlogEntry}}
 */
export function answerCard(card, rating, at, config, durationMs, balance = null) {
  const { card: c, fixedIvl } = nextStates(card, at.study, config, balance)[rating];
  const next = fromFsrs(c);
  const prev = card.revlog[card.revlog.length - 1];
  /** @type {RevlogEntry} */
  const entry = {
    t: at.real,
    rating,
    state: card.state,
    type: /** @type {RevlogEntry['type']} */ (revlogType(card.state)),
    // study days, as the scheduler counts them (engineCard)
    elapsed:
      card.lastReview === null ? 0 : Math.max(0, dayNumber(at.study) - dayNumber(card.lastReview)),
    duration: Math.round(durationMs),
    ivl: ankiIvl(c.state, next.due, at.study, c.scheduled_days),
    lastIvl: prev ? prev.ivl : 0,
    difficulty: c.difficulty,
    stability: c.stability,
    ...(fixedIvl ? { fixedIvl: true } : {}),
  };
  return { next, entry };
}

/**
 * Due time after each rating, for the answer buttons.
 * @param {Card} card
 * @param {number} studyNow
 * @param {DeckConfig} config
 * @param {Balance | null} [balance]
 * @returns {Record<Grade, number>} due study ms per rating
 */
export function previewDue(card, studyNow, config, balance = null) {
  const preview = nextStates(card, studyNow, config, balance);
  return {
    1: preview[1].card.due.getTime(),
    2: preview[2].card.due.getTime(),
    3: preview[3].card.due.getTime(),
    4: preview[4].card.due.getTime(),
  };
}

/**
 * Current retrievability (0..1). New cards return 0.
 * @param {Card} card
 * @param {number} studyNow
 * @param {DeckConfig} config
 */
export function retrievability(card, studyNow, config) {
  if (card.state === State.New) return 0;
  const now = new Date(studyNow);
  return schedulerFor(config).get_retrievability(engineCard(toFsrs(card), now), now, false);
}
