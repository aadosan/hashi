/**
 * Convert an Anki card (+ its revlog) to our card scheduling fields (SPEC §7.2):
 * 1. revlog exists -> replay with ts-fsrs;
 * 2. else cards.data holds an FSRS memory state (s, d) -> use it;
 * 3. else approximate from SM-2 interval and ease (fsrs-rs 6.6.2
 *    FSRS::memory_state_from_sm2, as used by Anki 26.x).
 * Anki due values: new = position; review / day-learn = days since collection
 * creation (col.crt); intraday learning = epoch seconds (rslib/src/card/mod.rs).
 */
import { default_w } from 'ts-fsrs';
import { replayWithLog } from '../sched/replay.js';
import { newCardState } from '../sched/fsrs.js';
import { studyTime, frozenBefore } from '../sched/clock.js';
import { DAY_MS, dayNumber, dayStart } from '../sched/day.js';

/** @typedef {import('./read.js').AnkiCard} AnkiCard */
/** @typedef {import('./read.js').AnkiRevlog} AnkiRevlog */
/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').RevlogEntry} RevlogEntry */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../sched/clock.js').FreezePeriod} FreezePeriod */

const S_MIN = 0.001;

/**
 * cards.data JSON (rslib/src/storage/card/data.rs: s, d, dr, decay, lrt, pos, cd).
 * Invalid data counts as empty, like Anki.
 * @param {string} raw
 * @returns {Record<string, any>}
 */
function parseCardData(raw) {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * FSRS-6 memory state from SM-2 values. Port of fsrs-rs 6.6.2 memory_state_from_sm2:
 *   factor = 0.9^(1/decay) - 1, decay = -w20
 *   S = max(ivl, S_MIN) * factor / (r^(1/decay) - 1)
 *   D = 11 - (ease - 1) / (e^w8 * S^-w9 * (e^((1 - r) * w10) - 1)), clamped to [1, 10]
 * @param {number} easeFactor   e.g. 2.5
 * @param {number} interval     days
 * @param {number} [sm2Retention]
 * @param {readonly number[]} [w]
 */
export function memoryStateFromSm2(easeFactor, interval, sm2Retention = 0.9, w = default_w) {
  const decay = -w[20];
  const factor = Math.pow(0.9, 1 / decay) - 1;
  const stability = (Math.max(interval, S_MIN) * factor) / (Math.pow(sm2Retention, 1 / decay) - 1);
  const difficulty =
    11 -
    (easeFactor - 1) /
      (Math.exp(w[8]) * Math.pow(stability, -w[9]) * Math.expm1((1 - sm2Retention) * w[10]));
  return { stability, difficulty: Math.min(10, Math.max(1, difficulty)) };
}

/**
 * Real time -> study clock. Times after `nowReal` keep the offset at `nowReal`
 * (a due date in the future is not pushed by an active freeze).
 * @param {number} real
 * @param {FreezePeriod[]} periods
 * @param {number} nowReal
 */
export function toStudy(real, periods, nowReal) {
  return real <= nowReal ? studyTime(real, periods) : real - frozenBefore(nowReal, periods);
}

/**
 * Anki revlog -> our entries (state / difficulty / stability are filled by replay).
 * Cramming in a filtered deck without rescheduling (type 3, factor 0) does not
 * count for FSRS in Anki; it is kept as a rating-0 history entry.
 * @param {AnkiRevlog[]} revlog
 * @returns {RevlogEntry[]}
 */
export function convertRevlog(revlog) {
  return [...revlog]
    .sort((a, b) => a.id - b.id)
    .map((r) => {
      const cram = r.type === 3 && r.factor === 0;
      return {
        t: r.id,
        rating: /** @type {RevlogEntry['rating']} */ (cram ? 0 : Math.min(4, Math.max(0, r.ease))),
        state: 0,
        type: /** @type {RevlogEntry['type']} */ (Math.min(5, Math.max(0, r.type))),
        elapsed: 0,
        duration: Math.max(0, r.time),
        ivl: r.ivl,
        lastIvl: r.lastIvl,
        difficulty: 0,
        stability: 0,
      };
    });
}

/**
 * @typedef {object} ConvertContext
 * @property {number} crt                collection creation (seconds)
 * @property {DeckConfig} config         target deck's config
 * @property {FreezePeriod[]} periods
 * @property {number} nowReal
 * @property {boolean} importScheduling
 */

/**
 * @param {AnkiCard} ac
 * @param {AnkiRevlog[]} revlog   this card's entries
 * @param {ConvertContext} ctx
 * @returns {{fields: Pick<Card, 'state' | 'due' | 'stability' | 'difficulty' | 'scheduledDays' | 'learningSteps' | 'reps' | 'lapses' | 'lastReview' | 'position' | 'suspended' | 'revlog' | 'baseState'>, method: 'new' | 'replay' | 'fsrs' | 'sm2'}}
 */
export function convertCard(ac, revlog, ctx) {
  const studyNow = toStudy(ctx.nowReal, ctx.periods, ctx.nowReal);
  const inFiltered = ac.odid !== 0;
  const due = inFiltered ? ac.odue : ac.due;
  const suspended = ctx.importScheduling && ac.queue === -1;
  const asNew = () => ({
    ...newCardState(studyNow),
    position: ac.type === 0 ? ac.due : 0,
    suspended,
    revlog: /** @type {RevlogEntry[]} */ ([]),
  });

  if (!ctx.importScheduling || ac.type === 0) {
    // new in Anki (or scheduling not imported): new card, history kept only with scheduling
    const fields = asNew();
    if (ctx.importScheduling && revlog.length) {
      const entries = convertRevlog(revlog);
      const last = entries[entries.length - 1];
      // The card is new in Anki although it has history (e.g. reset by an older Anki
      // that did not log it). Close the history with a reset entry so replaying the
      // revlog reproduces "new", keeping the revlog the source of truth.
      if (!(last.rating === 0 && last.type === 4 && last.ivl === 0)) {
        entries.push({
          t: last.t + 1,
          rating: 0,
          state: 0,
          type: 4,
          elapsed: 0,
          duration: 0,
          ivl: 0,
          lastIvl: last.ivl,
          difficulty: 0,
          stability: 0,
        });
      }
      fields.revlog = replayWithLog(entries, ctx.config, ctx.periods, ac.id).entries;
    }
    return { fields, method: 'new' };
  }

  if (revlog.length > 0) {
    const { state, entries } = replayWithLog(convertRevlog(revlog), ctx.config, ctx.periods, ac.id);
    if (state.state !== 0)
      return { fields: { ...state, position: 0, suspended, revlog: entries }, method: 'replay' };
    // only non-answer entries: fall through to the card's own state, keep history
    const rest = convertWithoutRevlog(ac, due, ctx, studyNow);
    return {
      fields: {
        ...rest.fields,
        suspended,
        revlog: entries,
        baseState: baseOf(rest.fields, ctx.nowReal),
      },
      method: rest.method,
    };
  }
  const rest = convertWithoutRevlog(ac, due, ctx, studyNow);
  return {
    fields: { ...rest.fields, suspended, revlog: [], baseState: baseOf(rest.fields, ctx.nowReal) },
    method: rest.method,
  };
}

/**
 * Starting state for replay of a card imported without usable history.
 * @param {ReturnType<typeof convertWithoutRevlog>['fields']} f
 * @param {number} at real ms
 * @returns {import('../model/types.js').BaseState}
 */
function baseOf(f, at) {
  const {
    state,
    due,
    stability,
    difficulty,
    scheduledDays,
    learningSteps,
    reps,
    lapses,
    lastReview,
  } = f;
  return {
    at,
    state,
    due,
    stability,
    difficulty,
    scheduledDays,
    learningSteps,
    reps,
    lapses,
    lastReview,
  };
}

/**
 * @param {AnkiCard} ac
 * @param {number} due        Anki due (home deck)
 * @param {ConvertContext} ctx
 * @param {number} studyNow
 */
function convertWithoutRevlog(ac, due, ctx, studyNow) {
  const crtMs = ctx.crt * 1000;
  // queue 1 (intraday learning): epoch seconds; otherwise days since crt, counted on
  // the calendar (a fixed 24 h step drifts by an hour across DST changes)
  const dueReal = ac.queue === 1 ? due * 1000 : dayStart(dayNumber(crtMs) + due);
  const data = parseCardData(ac.data);
  const hasFsrs = typeof data.s === 'number' && typeof data.d === 'number';
  const mem = hasFsrs
    ? { stability: data.s, difficulty: data.d }
    : memoryStateFromSm2((ac.factor || 2500) / 1000, Math.max(ac.ivl, 1));
  const lastReviewReal =
    typeof data.lrt === 'number' ? data.lrt * 1000 : dueReal - Math.max(ac.ivl, 0) * DAY_MS;
  const state = /** @type {Card['state']} */ (ac.type === 3 ? 3 : ac.type === 1 ? 1 : 2);
  return {
    fields: {
      ...newCardState(studyNow),
      state,
      due: toStudy(dueReal, ctx.periods, ctx.nowReal),
      stability: mem.stability,
      difficulty: mem.difficulty,
      scheduledDays: Math.max(ac.ivl, 0),
      learningSteps: 0,
      reps: ac.reps,
      lapses: ac.lapses,
      lastReview: toStudy(lastReviewReal, ctx.periods, ctx.nowReal),
      position: 0,
    },
    method: /** @type {'fsrs' | 'sm2'} */ (hasFsrs ? 'fsrs' : 'sm2'),
  };
}
