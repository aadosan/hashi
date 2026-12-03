/**
 * /api/optimize: FSRS parameter optimization with fsrs-rs (the optimizer Anki
 * uses), through @open-spaced-repetition/binding (native build on Netlify).
 *
 * Request: {cards: [[rating, deltaDays], ...][], current: number[] | null,
 * relearningSteps: number}. Every answer after a card's first becomes one
 * training item (the card's reviews up to it), as in fsrs-rs.
 * Response: {params, rmse, currentRmse, better, reviews}. The new parameters are
 * only "better" when their RMSE is at least MIN_IMPROVEMENT lower than the
 * current one. Anki takes any lower RMSE, but a fit that is better only by noise
 * can still move the initial stabilities a lot (2026-10: Good 2.3 -> 34 days for
 * an RMSE change of 0.0008 %). Initial stabilities are capped before the
 * comparison, as the client schedules with (src/core/sched/params.js).
 *
 * Auth as in /api/ai: Firebase ID token + ALLOWED_UIDS.
 */
import { verifyFirebaseToken } from './firebase-token.mjs';
import { capInitialStability, MIN_REVIEWS_TO_OPTIMIZE } from '../../src/core/sched/params.js';

/** Requests larger than this are refused (about 10x a 10k-review collection). */
const MAX_BODY_BYTES = 8_000_000;
/** Relative RMSE improvement needed to replace the current parameters. */
export const MIN_IMPROVEMENT = 0.05;

/** @param {number} status @param {object} body */
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/**
 * @param {unknown} cards
 * @returns {Array<Array<[number, number]>> | null}
 */
function parseCards(cards) {
  if (!Array.isArray(cards)) return null;
  for (const reviews of cards) {
    if (!Array.isArray(reviews)) return null;
    for (const r of reviews) {
      if (!Array.isArray(r) || r.length !== 2) return null;
      const [rating, delta] = r;
      if (![1, 2, 3, 4].includes(rating) || !Number.isInteger(delta) || delta < 0) return null;
    }
  }
  return /** @type {any} */ (cards);
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   verifyToken?: (token: string, projectId: string) => Promise<string>,
 *   fsrs?: Promise<typeof import('@open-spaced-repetition/binding')>,
 * }} [deps]
 */
export function createOptimizeHandler(deps = {}) {
  const env = deps.env ?? process.env;
  const verifyToken = deps.verifyToken ?? verifyFirebaseToken;
  // loaded on first use: the native module is large and only this route needs it
  let fsrsModule = deps.fsrs ?? null;

  /** @param {Request} req */
  return async function handler(req) {
    if (req.method !== 'POST') return json(405, { error: 'method' });
    const projectId = env.FIREBASE_PROJECT_ID;
    const allowed = (env.ALLOWED_UIDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!projectId || allowed.length === 0) return json(500, { error: 'not_configured' });

    const auth = req.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return json(401, { error: 'unauthenticated' });
    let uid;
    try {
      uid = await verifyToken(token, projectId);
    } catch {
      return json(401, { error: 'unauthenticated' });
    }
    if (!allowed.includes(uid)) return json(403, { error: 'forbidden' });

    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES)
      return json(413, { error: 'too_large' });
    let body;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'bad_request' });
    }
    const cards = parseCards(body?.cards);
    const current =
      Array.isArray(body?.current) && body.current.every((x) => typeof x === 'number')
        ? body.current
        : null;
    const relearningSteps = Number.isInteger(body?.relearningSteps) ? body.relearningSteps : 1;
    if (!cards) return json(400, { error: 'bad_request' });

    fsrsModule ??= import('@open-spaced-repetition/binding');
    const { FSRSBinding, FSRSBindingItem, FSRSBindingReview, computeParameters } = await fsrsModule;
    const items = [];
    for (const reviews of cards) {
      const all = reviews.map(([rating, delta]) => new FSRSBindingReview(rating, delta));
      for (let i = 1; i < all.length; i++) {
        // fsrs-rs trains and evaluates on items ending in a long-term review
        // (delta_t > 0) with at least one long-term review before it
        if (all[i].deltaT === 0) continue;
        const item = new FSRSBindingItem(all.slice(0, i + 1));
        if (item.longTermReviewCnt() > 0) items.push(item);
      }
    }
    if (items.length < MIN_REVIEWS_TO_OPTIMIZE)
      return json(422, { error: 'not_enough_data', reviews: items.length });

    try {
      const params = capInitialStability(
        await computeParameters(items, {
          enableShortTerm: true,
          numRelearningSteps: relearningSteps,
          timeout: 20_000,
        }),
      );
      const rmse = new FSRSBinding(params).evaluate(items).rmseBins;
      const currentRmse = new FSRSBinding(
        current ? capInitialStability(current) : undefined,
      ).evaluate(items).rmseBins;
      return json(200, {
        params,
        rmse,
        currentRmse,
        better: rmse < currentRmse * (1 - MIN_IMPROVEMENT),
        reviews: items.length,
      });
    } catch (e) {
      console.error('[optimize]', e);
      return json(500, { error: 'optimize_failed' });
    }
  };
}
