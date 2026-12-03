/**
 * Limits on optimized FSRS parameters and on when to optimize, shared by the
 * client and /api/optimize.
 * No imports: the server function loads this file as is.
 *
 * w[0..3] are the initial stabilities (days) after the first Again / Hard / Good /
 * Easy. fsrs-rs allows up to 100 days, so a history of well-known words can teach
 * it that one Good answer is worth a month (2026-10: Good 34 days). New words
 * should come back within days during first learning, so the optimized values
 * are capped; FSRS-6 defaults are 0.21 / 1.29 / 2.31 / 8.30.
 */
export const INITIAL_STABILITY_MAX = /** @type {const} */ ([1, 3, 5, 15]);

/**
 * Parameters with the initial stabilities capped (a copy; other weights unchanged).
 * @param {number[]} w
 */
export function capInitialStability(w) {
  return w.map((x, i) =>
    i < INITIAL_STABILITY_MAX.length ? Math.min(x, INITIAL_STABILITY_MAX[i]) : x,
  );
}

/** Fewer reviews than this keep the default parameters (fsrs-rs needs enough history). */
export const MIN_REVIEWS_TO_OPTIMIZE = 400;
