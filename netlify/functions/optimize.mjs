/**
 * /api/optimize: FSRS parameter optimization (see netlify/lib/optimize.mjs).
 * Netlify Functions v2 (Request -> Response).
 */
import { createOptimizeHandler } from '../lib/optimize.mjs';

export { createOptimizeHandler };

export default createOptimizeHandler();
