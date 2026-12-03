/**
 * IndexedDB implementation of the Storage interface.
 */
import { COLLECTIONS, INDEXES } from '../interface.js';

/** @typedef {import('../interface.js').Storage} Storage */
/** @typedef {import('../interface.js').Collection} Collection */

const DB_VERSION = 1;

/**
 * @template T
 * @param {IDBRequest<T>} req
 * @returns {Promise<T>}
 */
function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * @param {string} name
 * @returns {Promise<IDBDatabase>}
 */
function openDb(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const coll of COLLECTIONS) {
        if (db.objectStoreNames.contains(coll)) continue;
        const store = db.createObjectStore(coll, { keyPath: 'id' });
        for (const field of INDEXES[coll] ?? []) store.createIndex(field, field);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
  });
}

/**
 * @param {string} [name]
 * @returns {Promise<Storage>}
 */
export async function createIdbStorage(name = 'hashi') {
  const db = await openDb(name);

  /**
   * @param {Collection[]} colls
   * @param {IDBTransactionMode} mode
   */
  const tx = (colls, mode) => db.transaction(colls, mode);

  return {
    async get(collection, id) {
      return promisify(tx([collection], 'readonly').objectStore(collection).get(id));
    },

    async getMany(collection, ids) {
      const store = tx([collection], 'readonly').objectStore(collection);
      return Promise.all(ids.map((id) => promisify(store.get(id))));
    },

    async list(collection) {
      return promisify(tx([collection], 'readonly').objectStore(collection).getAll());
    },

    async query(collection, field, value) {
      if (!INDEXES[collection]?.includes(field)) {
        throw new Error(`No index ${collection}.${field}`);
      }
      return promisify(
        tx([collection], 'readonly').objectStore(collection).index(field).getAll(value),
      );
    },

    async write(ops) {
      if (ops.length === 0) return;
      const colls = [...new Set(ops.map((o) => o.collection))];
      const t = tx(colls, 'readwrite');
      const done = new Promise((resolve, reject) => {
        t.oncomplete = () => resolve(undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error ?? new Error('Transaction aborted'));
      });
      try {
        for (const op of ops) {
          const store = t.objectStore(op.collection);
          if (op.type === 'put') store.put(op.doc);
          else store.delete(op.id);
        }
      } catch (e) {
        // a synchronous error (e.g. missing key) does not abort the transaction by itself
        t.abort();
        done.catch(() => {});
        throw e;
      }
      await done;
    },

    async clear() {
      const t = tx(COLLECTIONS, 'readwrite');
      const done = new Promise((resolve, reject) => {
        t.oncomplete = () => resolve(undefined);
        t.onerror = () => reject(t.error);
      });
      for (const c of COLLECTIONS) t.objectStore(c).clear();
      await done;
    },

    close() {
      db.close();
    },
  };
}
