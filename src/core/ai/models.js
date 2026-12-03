/**
 * Which Gemini models answer (SPEC §11). Two tiers configured on the server,
 * each a comma-separated list, best first: "strong" (GEMINI_MODEL, Flash
 * models) and "lite" (GEMINI_FALLBACK_MODEL, Flash-Lite models). The client
 * only names a tier choice, never a model, so it cannot spend the key on
 * other models.
 *
 * Free-tier daily quotas are per model and per Google Cloud project (shared
 * by every app using the same key), and each Flash model has its own small
 * quota: listing several Flash models multiplies the strong requests a day.
 *
 * Automatic routing by action, not by judging the question (that would cost
 * another model call): explain and examples are simple and go to lite; the
 * kanji breakdown (readings, example words) and free questions go to strong.
 * Each choice is a chain: when a model is over its quota (429) or overloaded
 * (503), the next one answers.
 */

/** @typedef {'auto' | 'strong' | 'lite'} AiModelChoice */
/** @typedef {'strong' | 'lite'} AiTier */

export const AI_MODEL_CHOICES = /** @type {AiModelChoice[]} */ (['auto', 'strong', 'lite']);

/** @type {Record<import('./context.js').AiAction, AiTier>} */
export const ACTION_TIER = {
  explain: 'lite',
  examples: 'lite',
  kanji: 'strong',
  improve: 'strong',
  ask: 'strong',
};

/**
 * "a, b ,c" -> ["a", "b", "c"].
 * @param {string | undefined} value
 */
export function modelList(value) {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Models to try in order.
 * @param {import('./context.js').AiAction} action
 * @param {AiModelChoice} choice
 * @param {{strong: string[], lite: string[]}} models  from the environment; lite may be empty
 * @returns {string[]}
 */
export function modelChain(action, choice, models) {
  /** @type {AiTier[]} */
  const tiers =
    choice === 'lite'
      ? ['lite'] // a deliberate choice of the cheap models never spends the strong quota
      : choice === 'strong' || ACTION_TIER[action] === 'strong'
        ? ['strong', 'lite']
        : ['lite', 'strong'];
  const chain = [...new Set(tiers.flatMap((t) => models[t]))];
  // nothing configured for the chosen tier: the other models answer
  return chain.length ? chain : [...new Set([...models.strong, ...models.lite])];
}
