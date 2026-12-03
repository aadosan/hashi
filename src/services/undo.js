/**
 * Undo for writes. A write is recorded with the previous versions of every
 * document it touches; undo restores them in one atomic write.
 */

/** @typedef {import('../storage/interface.js').Storage} Storage */
/** @typedef {import('../storage/interface.js').WriteOp} WriteOp */

/**
 * @typedef {object} UndoEntry
 * @property {string} label
 * @property {WriteOp[]} inverse
 * @property {string} [kind]   e.g. "answer", used by Ctrl+Z in study
 */

const MAX_UNDO = 20;

/**
 * Build the ops that restore the state before `ops`.
 * For cards, revlog entries added by `ops` are listed in `revlogRemove`, since a
 * merging backend (Firestore arrayUnion) would otherwise keep them.
 * @param {Storage} storage
 * @param {WriteOp[]} ops
 * @returns {Promise<WriteOp[]>}
 */
export async function inverseOf(storage, ops) {
  /** @type {Map<string, WriteOp>} */
  const inverse = new Map();
  /** @type {Map<string, Set<number>>} revlog entry times present before */
  const before = new Map();
  for (const op of ops) {
    const id = op.type === 'put' ? op.doc.id : op.id;
    const key = `${op.collection}/${id}`;
    if (!inverse.has(key)) {
      const prev = await storage.get(op.collection, id);
      inverse.set(
        key,
        prev === undefined
          ? { type: 'delete', collection: op.collection, id }
          : { type: 'put', collection: op.collection, doc: /** @type {any} */ (prev) },
      );
      if (op.collection === 'cards') {
        before.set(
          key,
          new Set(/** @type {any} */ (prev?.revlog ?? []).map((/** @type {any} */ e) => e.t)),
        );
      }
    }
    if (op.collection === 'cards' && op.type === 'put') {
      const inv = /** @type {any} */ (inverse.get(key));
      if (inv.type === 'put') {
        const had = /** @type {Set<number>} */ (before.get(key));
        const added = (op.doc.revlog ?? []).filter((/** @type {any} */ e) => !had.has(e.t));
        if (added.length) inv.revlogRemove = [...(inv.revlogRemove ?? []), ...added];
      }
    }
  }
  return [...inverse.values()];
}

/**
 * Restored documents get a fresh updatedAt so last-write-wins backends accept them.
 * @param {WriteOp[]} ops
 * @param {number} now
 * @returns {WriteOp[]}
 */
function touch(ops, now) {
  return ops.map((op) =>
    op.type === 'put' && 'updatedAt' in op.doc ? { ...op, doc: { ...op.doc, updatedAt: now } } : op,
  );
}

/**
 * @param {Storage} storage
 * @param {() => number} [now]
 */
export function createUndoStack(storage, now = () => Date.now()) {
  /** @type {UndoEntry[]} */
  const stack = [];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const notify = () => listeners.forEach((fn) => fn());

  return {
    /**
     * Write ops and remember how to undo them.
     * @param {WriteOp[]} ops
     * @param {string} label
     * @param {string} [kind]
     */
    async write(ops, label, kind) {
      const inverse = await inverseOf(storage, ops);
      await storage.write(ops);
      stack.push({ label, inverse, kind });
      if (stack.length > MAX_UNDO) stack.shift();
      notify();
    },

    /** @returns {UndoEntry | undefined} */
    peek() {
      return stack[stack.length - 1];
    },

    /** Undo the most recent write. Returns its entry. */
    async undo() {
      const entry = stack.pop();
      if (!entry) return undefined;
      await storage.write(touch(entry.inverse, now()));
      notify();
      return entry;
    },

    /** Forget undo history (e.g. after a sync replay rewrote cards). */
    clear() {
      stack.length = 0;
      notify();
    },

    /** @param {() => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
