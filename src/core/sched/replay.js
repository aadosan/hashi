/**
 * Rebuild a card's scheduling state from its revlog (SPEC §3: the revlog is
 * the source of truth). Revlog times are real; they are converted to the study
 * clock with the given freeze periods before being fed to ts-fsrs.
 *
 * Entry semantics:
 * - rating 1-4: an answer. With `fixedIvl`, the stored ivl (picked by the load
 *   balancer from counts that differ between devices, or by seeded fuzz) replaces the fuzzed one,
 *   as long as it is still in the range the balancer could pick from (new FSRS
 *   parameters move the card otherwise).
 * - rating 0, type 4 (manual), ivl 0: reset to new ("Forget" / "Reset" in Anki);
 *   reps and lapses restart at 0 unless the entry has `keepCounts` (core/sched/forget.js).
 * - any other rating 0 entry (e.g. Anki's "Set due date", or cramming in a filtered
 *   deck without rescheduling): kept for history, ignored for the memory state.
 *
 * Cards imported without usable history (FSRS state from cards.data, or the SM-2
 * bridge) carry `baseState`: the state at import time. Replay starts from it and
 * applies only entries after `baseState.at`.
 */
import { createEmptyCard, State } from 'ts-fsrs';
import { DAY_MS } from './day.js';
import {
  schedulerFor,
  fromFsrs,
  toFsrs,
  newCardState,
  balancedRange,
  stepFor,
  scheduleAnswer,
} from './fsrs.js';
import { studyTime } from './clock.js';
import { fuzzBounds } from './load-balancer.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').RevlogEntry} RevlogEntry */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../model/types.js').BaseState} BaseState */
/** @typedef {import('./clock.js').FreezePeriod} FreezePeriod */
/** @typedef {ReturnType<typeof fromFsrs>} SchedFields */

/** @param {RevlogEntry} e */
export const isReset = (e) => e.rating === 0 && e.type === 4 && e.ivl === 0;
/** @param {RevlogEntry} e */
const affectsState = (e) => e.rating > 0 || isReset(e);

/**
 * Replay and also return each entry with the FSRS state before it and the
 * difficulty / stability after it filled in (used by import).
 * @param {RevlogEntry[]} revlog
 * @param {DeckConfig} config
 * @param {FreezePeriod[]} periods
 * @param {number} createdAt  real ms, used when there is no answer yet
 * @param {BaseState | null} [base]
 */
export function replayWithLog(revlog, config, periods, createdAt, base = null) {
  const f = schedulerFor(config);
  const entries = [...revlog].sort((a, b) => a.t - b.t);
  let state = base
    ? toFsrs(/** @type {any} */ (base))
    : createEmptyCard(new Date(studyTime(entries[0]?.t ?? createdAt, periods)));
  /** @type {RevlogEntry[]} */
  const filled = [];
  for (const e of entries) {
    if (base && e.t <= base.at) {
      filled.push(e); // history before the imported base state
      continue;
    }
    const at = new Date(studyTime(e.t, periods));
    const before = /** @type {RevlogEntry['state']} */ (state.state);
    if (e.rating > 0) {
      const rating = /** @type {1|2|3|4} */ (e.rating);
      const prev = state;
      state = scheduleAnswer(f, state, at, rating, config);
      state = { ...state, learning_steps: stepFor(state.state, state.learning_steps) };
      // Steps changed since this answer (e.g. "1d" added): it graduated then (a review
      // interval in the revlog, not this day step's), so the card stays graduated, as
      // in Anki, which does not reschedule cards when steps change. Its interval follows
      // the current parameters; the stored one is kept within their fuzz range.
      if (
        (state.state === State.Learning || state.state === State.Relearning) &&
        e.ivl > 0 &&
        e.ivl !== state.scheduled_days
      ) {
        const max = config.maximumInterval;
        const raw = schedulerFor(config, false).next_interval(state.stability, 0);
        const [low, high] = fuzzBounds(raw, 1, max);
        const days = e.ivl >= low && e.ivl <= high ? e.ivl : raw;
        state = {
          ...state,
          state: State.Review,
          learning_steps: 0,
          scheduled_days: days,
          due: new Date(at.getTime() + days * DAY_MS),
        };
      }
      // interval picked when answering (load balancer or seeded fuzz): kept, not recomputed
      const range =
        e.fixedIvl && state.state === State.Review && e.ivl > 0
          ? balancedRange(prev, at, rating, config)
          : null;
      if (range && e.ivl >= range[0] && e.ivl <= range[1])
        state = {
          ...state,
          scheduled_days: e.ivl,
          due: new Date(at.getTime() + e.ivl * DAY_MS),
        };
      filled.push({
        ...e,
        state: before,
        difficulty: state.difficulty,
        stability: state.stability,
      });
    } else {
      if (isReset(e)) {
        const { reps, lapses } = state;
        state = createEmptyCard(at);
        if (e.keepCounts) state = { ...state, reps, lapses };
      }
      filled.push({ ...e, state: before });
    }
  }
  return { state: fromFsrs(state), entries: filled };
}

/**
 * @param {Card} card                 identity fields, revlog and baseState are used
 * @param {DeckConfig} config
 * @param {FreezePeriod[]} periods
 * @returns {SchedFields}
 */
export function replayRevlog(card, config, periods) {
  const base = card.baseState ?? null;
  if (!base && !card.revlog.some(affectsState)) return newCardState(studyTime(card.id, periods));
  return replayWithLog(card.revlog, config, periods, card.id, base).state;
}

const SCHED_KEYS = /** @type {const} */ ([
  'state',
  'due',
  'stability',
  'difficulty',
  'scheduledDays',
  'learningSteps',
  'reps',
  'lapses',
  'lastReview',
]);

/**
 * Reconcile a card with its revlog after a sync (SPEC §3): when answers from
 * several devices were merged, the stored state may come from a device that did
 * not know every answer. Returns the replayed fields when they differ from the
 * stored ones, or null when the card is consistent (or has nothing to replay).
 * @param {Card} card
 * @param {DeckConfig} config
 * @param {FreezePeriod[]} periods
 * @returns {SchedFields | null}
 */
export function reconcile(card, config, periods) {
  if (!card.baseState && !card.revlog.some(affectsState)) return null;
  const replayed = replayRevlog(card, config, periods);
  return SCHED_KEYS.every((k) => replayed[k] === card[k]) ? null : replayed;
}
