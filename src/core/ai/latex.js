/**
 * Models sometimes write symbols as LaTeX ("ichinensei $\rightarrow$ 一年生"),
 * which the app does not render. The prompts ask for plain symbols; this turns
 * the common commands that still slip through into Unicode. Pure.
 */

const SYMBOLS = /** @type {Record<string, string>} */ ({
  rightarrow: '→',
  to: '→',
  longrightarrow: '→',
  leftarrow: '←',
  gets: '←',
  longleftarrow: '←',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
  implies: '⇒',
  times: '×',
  cdot: '·',
  approx: '≈',
  neq: '≠',
  ne: '≠',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  pm: '±',
  ldots: '…',
  dots: '…',
  sim: '~',
  checkmark: '✓',
});

const NAMES = Object.keys(SYMBOLS)
  .sort((a, b) => b.length - a.length)
  .join('|');
// $\rightarrow$, $ \to $, \(\rightarrow\) and a bare \rightarrow
const INLINE = new RegExp(String.raw`\$\s*\\(${NAMES})\s*\$|\\\(\s*\\(${NAMES})\s*\\\)`, 'g');
const BARE = new RegExp(String.raw`\\(${NAMES})(?![A-Za-z])`, 'g');

/**
 * @param {string} text
 * @returns {string}
 */
export function plainSymbols(text) {
  if (!text.includes('\\')) return text;
  return text
    .replace(INLINE, (_, a, b) => SYMBOLS[a ?? b])
    .replace(BARE, (_, name) => SYMBOLS[name]);
}

/** Prompt rule shared by the assistant and "Add with AI". */
export const PLAIN_SYMBOLS_RULE =
  'Write symbols as plain Unicode characters (→, ×, ≈); never use LaTeX or $...$ math.';
