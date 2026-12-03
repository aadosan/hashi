import { describe, expect, it } from 'vitest';
import { createOptimizeHandler, MIN_IMPROVEMENT } from '../../netlify/lib/optimize.mjs';
import { INITIAL_STABILITY_MAX } from '../../src/core/sched/params.js';

const env = { FIREBASE_PROJECT_ID: 'p', ALLOWED_UIDS: 'me' };
const handler = createOptimizeHandler({ env, verifyToken: async (t) => t });

/** @param {object} body @param {string} [token] */
const call = (body, token = 'me') =>
  handler(
    new Request('http://x/api/optimize', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

/** Deterministic histories: mostly Good with growing gaps, some lapses. */
function histories(n) {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const reviews = [[3, 0]];
    let gap = 1;
    for (let i = 0; i < 5; i++) {
      const fail = rnd() < 0.15 + gap / 200;
      reviews.push([fail ? 1 : rnd() < 0.1 ? 4 : 3, gap]);
      gap = fail ? 1 : Math.round(gap * (2 + rnd()));
    }
    return reviews;
  });
}

describe('/api/optimize', () => {
  it('rejects other accounts and bad input', async () => {
    expect((await call({ cards: [] }, 'other')).status).toBe(403);
    expect((await call({ cards: [[[5, 0]]] })).status).toBe(400);
    const few = await call({ cards: histories(10) });
    expect(few.status).toBe(422);
    expect((await few.json()).error).toBe('not_enough_data');
  });

  it('computes 21 parameters with fsrs-rs and compares them to the current ones', async () => {
    const res = await call({ cards: histories(400), current: null, relearningSteps: 1 });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.params).toHaveLength(21);
    INITIAL_STABILITY_MAX.forEach((max, i) => expect(out.params[i]).toBeLessThanOrEqual(max));
    expect(out.reviews).toBe(2000);
    expect(out.rmse).toBeGreaterThan(0);
    expect(typeof out.better).toBe('boolean');
    expect(out.better).toBe(out.rmse < out.currentRmse * (1 - MIN_IMPROVEMENT));
  }, 60_000);

  it('accepts same-day learning and relearning answers', async () => {
    // same-day steps (delta 0) end no training item: fsrs-rs rejects them in evaluation
    const cards = histories(300).map((r, i) => (i % 3 ? [r[0], [3, 0], ...r.slice(1), [3, 0]] : r));
    const res = await call({ cards, current: null, relearningSteps: 1 });
    expect(res.status).toBe(200);
    expect((await res.json()).params).toHaveLength(21);
  }, 60_000);
});
