import { describe, expect, it } from 'vitest';
import { answerCard, schedulerFor, previewDue } from '../../../src/core/sched/fsrs.js';
import { replayRevlog, reconcile } from '../../../src/core/sched/replay.js';
import { studyTime } from '../../../src/core/sched/clock.js';
import { FSRSVersion, default_w } from 'ts-fsrs';
import { at, config, DAY, MIN, makeCard } from './helpers.js';

/**
 * Simulate answering a card at the given real times, using the study clock.
 * @param {[number, 1 | 2 | 3 | 4][]} answers
 * @param {import('../../../src/core/sched/clock.js').FreezePeriod[]} periods
 */
function simulate(answers, periods = []) {
  let card = makeCard({ id: answers[0][0] - 1000 });
  for (const [real, rating] of answers) {
    const { next, entry } = answerCard(
      card,
      rating,
      { real, study: studyTime(real, periods) },
      config,
      5000,
    );
    card = { ...card, ...next, revlog: [...card.revlog, entry] };
  }
  return card;
}

const T = at(2026, 1, 5, 9);
const HISTORY = /** @type {[number, 1 | 2 | 3 | 4][]} */ ([
  [T, 3],
  [T + 10 * MIN, 3],
  [T + 1 * DAY, 3],
  [T + 5 * DAY, 2],
  [T + 20 * DAY, 3],
  [T + 60 * DAY, 1],
  [T + 60 * DAY + 10 * MIN, 3],
  [T + 70 * DAY, 4],
  [T + 150 * DAY, 3],
]);

describe('ts-fsrs version', () => {
  it('is FSRS-6 with 21 weights', () => {
    expect(FSRSVersion).toMatch(/FSRS-6/);
    expect(default_w).toHaveLength(21);
  });
});

describe('replay determinism', () => {
  it('replay reproduces the live state exactly, including fuzzed intervals', () => {
    const live = simulate(HISTORY);
    expect(live.scheduledDays).toBeGreaterThan(2.5); // fuzz applies to intervals >= 2.5 days
    const replayed = replayRevlog(live, config, []);
    expect(replayed).toEqual({
      state: live.state,
      due: live.due,
      stability: live.stability,
      difficulty: live.difficulty,
      scheduledDays: live.scheduledDays,
      learningSteps: live.learningSteps,
      reps: live.reps,
      lapses: live.lapses,
      lastReview: live.lastReview,
    });
  });

  it('gives identical results across fresh scheduler instances and repeated runs', () => {
    const a = replayRevlog(simulate(HISTORY), config, []);
    const b = replayRevlog(
      simulate(HISTORY),
      { ...config, learningSteps: [...config.learningSteps] },
      [],
    );
    expect(b).toEqual(a);
    // a different config instance with equal values builds a fresh FSRS object only if the key differs
    expect(schedulerFor({ ...config })).toBe(schedulerFor(config));
  });

  it('is deterministic with freeze periods and uses the study clock', () => {
    const periods = [{ start: T + 30 * DAY, end: T + 45 * DAY }];
    const shifted = HISTORY.map(
      ([t, r]) => /** @type {[number, 1|2|3|4]} */ ([t >= T + 30 * DAY ? t + 15 * DAY : t, r]),
    );
    const frozen = simulate(shifted, periods);
    // the same history on the study clock without freezes gives the same state
    const plain = simulate(HISTORY);
    expect(frozen.due).toBe(plain.due);
    expect(frozen.stability).toBe(plain.stability);
    expect(replayRevlog(frozen, config, periods)).toEqual(replayRevlog(plain, config, []));
    // revlog keeps real timestamps
    expect(frozen.revlog.map((e) => e.t)).toEqual(shifted.map(([t]) => t));
  });

  it('reconciles a card whose stored state misses merged answers (two devices offline)', () => {
    // device A answers Good at T+5d, device B answers Again at T+6d; both offline
    const start = simulate(HISTORY.slice(0, 3));
    const ta = T + 5 * DAY;
    const tb = T + 6 * DAY;
    const a = answerCard(start, 3, { real: ta, study: ta }, config, 1000);
    const b = answerCard(start, 1, { real: tb, study: tb }, config, 1000);
    // server after sync: revlog union, card fields from the last writer (B)
    const merged = { ...start, ...b.next, revlog: [...start.revlog, a.entry, b.entry] };
    const fixed = reconcile(merged, config, []);
    expect(fixed).not.toBeNull();
    // both devices compute the same state from the same revlog
    const expected = replayRevlog(
      { ...start, revlog: [...start.revlog, b.entry, a.entry] },
      config,
      [],
    );
    expect(fixed).toEqual(expected);
    expect(fixed?.reps).toBe(5);
    // after rewriting, the card is consistent
    expect(reconcile({ ...merged, ...fixed }, config, [])).toBeNull();
  });

  it('replays from the imported base state for cards without history', () => {
    const base = {
      at: T,
      state: 2,
      due: T + 30 * DAY,
      stability: 31.5,
      difficulty: 4.2,
      scheduledDays: 30,
      learningSteps: 0,
      reps: 5,
      lapses: 0,
      lastReview: T,
    };
    const card = makeCard({ ...base, baseState: /** @type {any} */ (base), revlog: [] });
    expect(reconcile(card, config, [])).toBeNull();
    const at = T + 31 * DAY;
    const { next, entry } = answerCard(card, 3, { real: at, study: at }, config, 1000);
    const answered = { ...card, ...next, revlog: [entry] };
    expect(reconcile(answered, config, [])).toBeNull();
    expect(replayRevlog(answered, config, []).stability).toBe(next.stability);
  });
});

describe('answer buttons', () => {
  it('previews increasing due times for a review card', () => {
    const card = simulate(HISTORY.slice(0, 4));
    const now = T + 20 * DAY;
    const p = previewDue(card, now, config);
    expect(p[1]).toBeLessThan(p[2]);
    expect(p[2]).toBeLessThan(p[3]);
    expect(p[3]).toBeLessThan(p[4]);
  });

  it('records Anki-style revlog fields', () => {
    const card = simulate(HISTORY.slice(0, 3));
    const [first, second, third] = card.revlog;
    expect(first).toMatchObject({ rating: 3, state: 0, type: 0, lastIvl: 0, duration: 5000 });
    expect(first.ivl).toBeLessThan(0); // learning step in seconds
    expect(second.lastIvl).toBe(first.ivl);
    expect(third.ivl).toBeGreaterThanOrEqual(1);
  });
});

describe('learning steps as in Anki', () => {
  const cfg = { ...config, learningSteps: ['1m', '10m', '1d'], relearningSteps: ['10m'] };
  /** @param {[number, 1 | 2 | 3 | 4][]} answers */
  const study = (answers) => {
    let card = makeCard({ id: T - 1000 });
    for (const [real, rating] of answers) {
      const { next, entry } = answerCard(card, rating, { real, study: real }, cfg, 5000);
      card = { ...card, ...next, revlog: [...card.revlog, entry] };
    }
    return card;
  };

  it('keeps a card on a day-long step in learning', () => {
    const card = study([
      [T, 3],
      [T + 10 * MIN, 3],
    ]);
    expect(card.state).toBe(1);
    expect(card.learningSteps).toBe(2);
    expect(card.due).toBe(T + 10 * MIN + DAY);
    expect(reconcile(card, cfg, [])).toBeNull();
    const [again, hard, good] = Object.values(previewDue(card, card.due, cfg)).map(
      (d) => d - card.due,
    );
    expect([again, hard]).toEqual([MIN, DAY]); // back to the first step; Hard repeats the step
    expect(good).toBeGreaterThanOrEqual(DAY); // the last step: graduates
  });

  it('starts the steps again on Again, with no lapse', () => {
    const card = study([
      [T, 3],
      [T + 10 * MIN, 3],
      [T + 10 * MIN + DAY, 1],
    ]);
    expect(card).toMatchObject({ state: 1, learningSteps: 0, lapses: 0 });
    expect(card.revlog.at(-1)?.type).toBe(0);
    expect(card.due).toBe(T + 11 * MIN + DAY);
    expect(reconcile(card, cfg, [])).toBeNull();
  });

  it('keeps a card graduated when a day step was added later', () => {
    const old = { ...cfg, learningSteps: ['1m', '10m'] };
    let card = makeCard({ id: T - 1000 });
    for (const [real, rating] of /** @type {[number, 1 | 2 | 3 | 4][]} */ ([
      [T, 3],
      [T + 10 * MIN, 3], // graduates with the old steps
      [T + 10 * DAY, 2],
    ])) {
      const { next, entry } = answerCard(card, rating, { real, study: real }, old, 5000);
      card = { ...card, ...next, revlog: [...card.revlog, entry] };
    }
    expect(card.state).toBe(2);
    // replayed with the new steps it is still a review card, not back on the 1d step
    const replayed = replayRevlog(card, cfg, []);
    expect(replayed.state).toBe(2);
    expect(replayed.lapses).toBe(0);
    expect(replayed.due).toBeGreaterThan(T + 10 * DAY + DAY);
  });

  it('repeats a later step on Hard', () => {
    const card = study([[T, 3]]); // on the 10m step
    const hard = previewDue(card, card.due, cfg)[2];
    expect(hard - card.due).toBe(10 * MIN); // ts-fsrs alone: the average of 1m and 10m
  });
});

describe('elapsed days', () => {
  // ts-fsrs alone counts UTC calendar dates; days here start at 04:00 local
  const answer = (
    /** @type {any} */ card,
    /** @type {1|2|3|4} */ rating,
    /** @type {number} */ t,
  ) => {
    const { next, entry } = answerCard(card, rating, { real: t, study: t }, config, 5000);
    return { ...card, ...next, revlog: [...card.revlog, entry] };
  };

  it('two answers in one study day are a same-day review', () => {
    const start = at(2026, 3, 10, 4); // 04:00, start of a study day
    const first = answer(makeCard({ id: start - 1000 }), 3, start);
    const second = answer(first, 3, start + 23 * 60 * MIN); // 03:00 the next night
    expect(second.stability).toBe(first.stability); // short-term Good keeps S
    expect(replayRevlog(second, config, []).stability).toBe(second.stability);
  });

  it('answers on both sides of the rollover are a day apart', () => {
    const first = answer(makeCard({ id: 1 }), 3, at(2026, 3, 10, 3, 50));
    const second = answer(first, 3, at(2026, 3, 10, 4, 10)); // 20 minutes later, next study day
    expect(second.stability).toBeGreaterThan(first.stability);
    expect(second.revlog[1].elapsed).toBe(1); // study days, as the scheduler counts them
  });
});
