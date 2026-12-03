/**
 * Library search: plain text plus an optional subset of Anki's search syntax
 * (SPEC §6): deck:, tag:, note:, is:new|learn|review|suspended|buried|due|waiting,
 * flag:N, added:N, "exact phrase", -negation. Terms are ANDed.
 * Semantics follow the Anki manual (docs.ankiweb.net/searching.html):
 * deck: includes subdecks, tag: includes child tags, * is a wildcard,
 * matching is case-insensitive.
 */

/**
 * @typedef {{kind: 'text', value: string}
 *   | {kind: 'deck' | 'tag' | 'note', value: string}
 *   | {kind: 'is', value: 'new' | 'learn' | 'review' | 'suspended' | 'buried' | 'due' | 'waiting'}
 *   | {kind: 'flag', value: number}
 *   | {kind: 'added', value: number}
 *   | {kind: 'or', terms: Term[]}} Term  'or' only comes from filter chips, not from the parser
 * @typedef {{term: Term, negated: boolean}} Clause
 */

const IS_VALUES = new Set(['new', 'learn', 'review', 'suspended', 'buried', 'due', 'waiting']);

/**
 * Split on whitespace, keeping "quoted phrases" (and key:"quoted values") together.
 * @param {string} input
 */
function tokenize(input) {
  /** @type {string[]} */
  const out = [];
  const re = /-?(?:[a-z]+:)?"[^"]*"?|\S+/gi;
  let m;
  while ((m = re.exec(input))) out.push(m[0]);
  return out;
}

/**
 * @param {string} input
 * @returns {{clauses: Clause[], errors: string[]}}
 */
export function parseSearch(input) {
  /** @type {Clause[]} */
  const clauses = [];
  /** @type {string[]} */
  const errors = [];
  for (let tok of tokenize(input.trim())) {
    let negated = false;
    if (tok.startsWith('-') && tok.length > 1) {
      negated = true;
      tok = tok.slice(1);
    }
    const unquote = (/** @type {string} */ s) => s.replace(/^"|"$/g, '');
    const m = /^([a-z]+):(.*)$/i.exec(tok);
    if (!m || tok.startsWith('"')) {
      const value = unquote(tok);
      if (value) clauses.push({ term: { kind: 'text', value }, negated });
      continue;
    }
    const key = m[1].toLowerCase();
    const value = unquote(m[2]);
    switch (key) {
      case 'deck':
      case 'tag':
      case 'note':
        clauses.push({ term: { kind: key, value }, negated });
        break;
      case 'is':
        if (IS_VALUES.has(value.toLowerCase())) {
          clauses.push({
            term: /** @type {Term} */ ({ kind: 'is', value: value.toLowerCase() }),
            negated,
          });
        } else errors.push(`Unknown is:${value}`);
        break;
      case 'flag':
      case 'added': {
        const n = Number.parseInt(value, 10);
        if (Number.isInteger(n) && n >= 0) clauses.push({ term: { kind: key, value: n }, negated });
        else errors.push(`Invalid ${key}:${value}`);
        break;
      }
      default:
        // unknown prefix: treat the whole token as text, like a field search Anki would reject
        clauses.push({ term: { kind: 'text', value: unquote(tok) }, negated });
    }
  }
  return { clauses, errors };
}

/**
 * Glob with * wildcards to a case-insensitive RegExp.
 * @param {string} glob
 * @param {boolean} [anchored]
 */
export function globToRegExp(glob, anchored = true) {
  const body = glob
    .split('*')
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(anchored ? `^${body}$` : body, 'i');
}
