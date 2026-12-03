/**
 * Minimal SequenceMatcher (Python difflib semantics, no junk heuristics).
 * Anki's typeanswer.rs uses the difflib crate, a port of Python's difflib.
 */

/**
 * @typedef {['equal' | 'replace' | 'delete' | 'insert', number, number, number, number]} Opcode
 */

/**
 * @template T
 * @param {T[]} a
 * @param {T[]} b
 * @returns {Opcode[]}
 */
export function getOpcodes(a, b) {
  /** @type {Map<T, number[]>} */
  const b2j = new Map();
  b.forEach((x, j) => {
    const list = b2j.get(x);
    if (list) list.push(j);
    else b2j.set(x, [j]);
  });

  /**
   * @param {number} alo
   * @param {number} ahi
   * @param {number} blo
   * @param {number} bhi
   */
  function longestMatch(alo, ahi, blo, bhi) {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    /** @type {Map<number, number>} */
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      /** @type {Map<number, number>} */
      const next = new Map();
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    return [besti, bestj, bestsize];
  }

  /** @type {[number, number, number][]} */
  const blocks = [];
  /** @type {[number, number, number, number][]} */
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = /** @type {[number, number, number, number]} */ (queue.pop());
    const [i, j, k] = longestMatch(alo, ahi, blo, bhi);
    if (k) {
      blocks.push([i, j, k]);
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  // collapse adjacent blocks
  /** @type {[number, number, number][]} */
  const merged = [];
  for (const blk of blocks) {
    const last = merged[merged.length - 1];
    if (last && last[0] + last[2] === blk[0] && last[1] + last[2] === blk[1]) last[2] += blk[2];
    else merged.push([...blk]);
  }
  merged.push([a.length, b.length, 0]);

  /** @type {Opcode[]} */
  const ops = [];
  let i = 0;
  let j = 0;
  for (const [ai, bj, size] of merged) {
    /** @type {Opcode[0] | ''} */
    let tag = '';
    if (i < ai && j < bj) tag = 'replace';
    else if (i < ai) tag = 'delete';
    else if (j < bj) tag = 'insert';
    if (tag) ops.push([tag, i, ai, j, bj]);
    i = ai + size;
    j = bj + size;
    if (size) ops.push(['equal', ai, i, bj, j]);
  }
  return ops;
}
