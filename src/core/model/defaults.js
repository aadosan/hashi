/**
 * Default records. Values follow Anki defaults (deck options manual) unless
 * SPEC says otherwise.
 */

/** @typedef {import('./types.js').DeckConfig} DeckConfig */

export const DEFAULT_DECK_ID = 1;
export const DEFAULT_CONFIG_ID = 1;

/**
 * @param {number} updatedAt
 * @returns {DeckConfig}
 */
export function defaultDeckConfig(updatedAt) {
  return {
    id: DEFAULT_CONFIG_ID,
    name: 'Default',
    desiredRetention: 0.9,
    newPerDay: 20,
    reviewsPerDay: 200,
    // the user's standard (2026-11-07): a step of one day before FSRS takes over, also after a lapse
    learningSteps: ['1m', '10m', '1d'],
    relearningSteps: ['10m', '1d'],
    maximumInterval: 36500,
    buryNew: true,
    buryReviews: true,
    // Anki uses 8; 4 tags hard cards sooner: at 93% retention ~7% of reviews fail, so
    // 4 lapses in the first ~15 reviews happen by chance to only ~1.5% of cards
    leechThreshold: 4,
    updatedAt,
  };
}
