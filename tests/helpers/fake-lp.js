/** Fake model output for the pronunciation tests (tests/core/pron). */
/** Fake log P: frames "say" the given letters, with blanks between. */
export function fakeLp(
  /** @type {string} */ text,
  /** @type {Record<string, number>} */ vocab,
  blank = '<pad>',
) {
  const ids = Object.keys(vocab).length;
  /** @type {Float64Array[]} */
  const rows = [];
  const push = (/** @type {number} */ id) => {
    const r = new Float64Array(ids).fill(Math.log(0.01 / (ids - 1)));
    r[id] = Math.log(0.99);
    rows.push(r, r);
  };
  push(vocab[blank]);
  for (const c of text) {
    push(vocab[c]);
    push(vocab[blank]);
  }
  return rows;
}
