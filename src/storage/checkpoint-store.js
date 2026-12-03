/**
 * Local store for paused imports (SPEC §9.1): when an import would exceed the daily
 * write budget, the remaining write operations are kept here and resumed later.
 * Device-local IndexedDB; a checkpoint is only useful on the device that started it.
 */

const DB_NAME = 'hashi-checkpoints';

/**
 * @typedef {object} ImportCheckpoint
 * @property {string} id            'import'
 * @property {string} fileName
 * @property {any[]} ops            remaining WriteOps
 * @property {number} total         ops in the whole import
 * @property {any} summary          ImportSummary of the planned import
 * @property {number} createdAt
 */

/** @param {string} [name] */
export async function createCheckpointStore(name = DB_NAME) {
  /** @type {IDBDatabase} */
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('checkpoints', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  /**
   * @template T
   * @param {IDBTransactionMode} mode
   * @param {(s: IDBObjectStore) => IDBRequest<T>} fn
   * @returns {Promise<T>}
   */
  const run = (mode, fn) =>
    new Promise((resolve, reject) => {
      const req = fn(db.transaction('checkpoints', mode).objectStore('checkpoints'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return {
    /** @returns {Promise<ImportCheckpoint | undefined>} */
    get: () => run('readonly', (s) => s.get('import')),
    /** @param {ImportCheckpoint} cp */
    save: (cp) => run('readwrite', (s) => s.put(cp)).then(() => undefined),
    clear: () => run('readwrite', (s) => s.delete('import')).then(() => undefined),
    close: () => db.close(),
  };
}

/** @typedef {Awaited<ReturnType<typeof createCheckpointStore>>} CheckpointStore */
