/**
 * Firestore implementation of the Storage interface (SPEC §9.1).
 *
 * Reads come from the local cache; `pull()` fetches only documents changed since
 * the last pull (server-set `syncedAt`), so normal use costs few reads.
 * Deletes are soft (`_deleted: true`) so other devices learn about them from the
 * same incremental pull. Card revlogs merge with arrayUnion across devices; an
 * undo removes entries with arrayRemove. Writes are applied to the local cache at
 * once and are not awaited on the server (offline commits never resolve until
 * the connection returns); `status()` reports pending writes.
 *
 * Versions: every write carries `_v` (the build's data version, app/version.js).
 * A pull that sees a higher one makes this build outdated: it refuses to write
 * (OutdatedError) until it is reloaded, and remembers that across launches.
 * `_at` (server time of the write) lets the rules reject a build that predates
 * `_v`: its card writes merge into the document and would keep the stored `_v`.
 * Cards also carry `_rl`: the revlog length their stored state was computed from,
 * so sync replays only cards whose revlog grew elsewhere (services/sync.js).
 */
import {
  collection as fsCollection,
  doc as fsDoc,
  getDocFromCache,
  getDocsFromCache,
  getDocsFromServer,
  query,
  where,
  writeBatch,
  arrayUnion,
  arrayRemove,
  serverTimestamp,
  Timestamp,
  terminate,
  clearIndexedDbPersistence,
} from 'firebase/firestore';
import { COLLECTIONS, INDEXES } from '../interface.js';

/** @typedef {import('../interface.js').Storage} Storage */
/** @typedef {import('../interface.js').Collection} Collection */
/** @typedef {import('../interface.js').WriteOp} WriteOp */
/** @typedef {import('firebase/firestore').Firestore} Firestore */

// _by: the device that wrote the document last, so a pull can tell its own
// writes coming back from changes made on other devices; _v: its data version;
// _at: the server time of this very write, which the rules require on every
// update of a versioned document (firestore.rules.template)
const INTERNAL = ['syncedAt', '_deleted', '_by', '_v', '_at'];
/** Firestore's limit of writes per batch. */
const MAX_BATCH_WRITES = 500;

/** A newer build wrote data this build may not overwrite. */
export class OutdatedError extends Error {
  /** @param {string} [message] */
  constructor(message = 'A newer version of the app wrote this data. Reload the app.') {
    super(message);
    this.name = 'OutdatedError';
    this.code = 'outdated';
  }
}

/**
 * @typedef {object} SyncStatus
 * @property {boolean} online      the browser reports a connection and the server was not unreachable
 * @property {boolean} connecting  online, but no pull has finished yet
 * @property {number} pending      writes not yet acknowledged by the server
 * @property {number | null} lastPull  real ms of the last successful pull
 * @property {boolean} outdated    a newer build wrote data: writes are refused until reload
 */

/**
 * @param {Firestore} db
 * @param {string} uid
 * @param {{now?: () => number, version?: number, outdatedMessage?: string, keyValue?: {get: (k: string) => string | null, set: (k: string, v: string) => void, remove: (k: string) => void}, onWriteError?: (e: unknown) => void}} [opts]
 *   version: data version written as `_v` (default 0)
 * @returns {Storage & {pull: () => Promise<{changed: Record<Collection, any[]>}>, hasSynced: () => boolean, status: () => SyncStatus, subscribe: (fn: (s: SyncStatus) => void) => () => void, noteDataVersion: (v: number) => void, writesToday: () => number, flush: () => Promise<void>}}
 */
export function createFirestoreStorage(db, uid, opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const kv = opts.keyValue ?? memoryKeyValue();
  const deviceId =
    kv.get('deviceId') ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  kv.set('deviceId', deviceId);
  const version = opts.version ?? 0;
  // the highest data version seen in a pull, kept so a relaunch of the same old
  // build stays outdated (those documents do not come back in later pulls)
  const seenKey = `dataVersion:${uid}`;
  let outdated = (Number(kv.get(seenKey)) || 0) > version;
  /** @type {Set<Promise<unknown>>} */
  const inflight = new Set();
  /** @type {Set<(s: SyncStatus) => void>} */
  const listeners = new Set();
  let online = typeof navigator === 'undefined' ? true : navigator.onLine;
  /** @type {number | null} */
  let lastPull = null;
  // navigator.onLine is not enough: the installed iOS app reports online in
  // airplane mode. A failed pull marks the server unreachable until one succeeds.
  /** @type {boolean | null} */
  let reachable = null;

  const status = () => ({
    online: online && reachable !== false,
    connecting: online && reachable === null,
    pending: inflight.size,
    lastPull,
    outdated,
  });
  const notify = () => listeners.forEach((fn) => fn(status()));
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      online = true;
      reachable = null;
      notify();
    });
    window.addEventListener('offline', () => {
      online = false;
      notify();
    });
  }

  /** @param {Collection} c */
  const coll = (c) => fsCollection(db, 'users', uid, c);
  /** @param {Collection} c @param {number | string} id */
  const ref = (c, id) => fsDoc(db, 'users', uid, c, String(id));

  /**
   * Strip internal fields; undefined for soft-deleted docs. Cards without revlog
   * entries are stored without the field (arrayUnion needs at least one value).
   * @param {Collection} c
   * @param {any} data
   */
  const clean = (c, data) => {
    if (!data || data._deleted) return undefined;
    const out = { ...data };
    for (const k of INTERNAL) delete out[k];
    if (c === 'cards') out.revlog = out.revlog ?? [];
    return out;
  };

  /** @param {Collection} c @param {number | string} id */
  async function cachedDoc(c, id) {
    try {
      return clean(c, (await getDocFromCache(ref(c, id))).data());
    } catch {
      return undefined; // not in cache
    }
  }

  const dayKey = () => `writes:${uid}:${new Date(now()).toISOString().slice(0, 10)}`;
  /** @param {number} n */
  const countWrites = (n) => kv.set(dayKey(), String((Number(kv.get(dayKey())) || 0) + n));

  /**
   * Query every collection for documents changed since its last pull.
   * Collections in parallel: each query is a network round trip.
   * @param {Record<string, any[]>} changed  filled per collection
   */
  /** @param {Record<string, any[]>} changed @returns {Promise<number>} documents written elsewhere */
  async function pullAll(changed) {
    let foreign = 0;
    let newest = 0;
    await Promise.all(
      COLLECTIONS.map(async (c) => {
        const key = `sync:${uid}:${c}`;
        const since = Number(kv.get(key)) || 0;
        const snap = await getDocsFromServer(
          query(coll(c), where('syncedAt', '>', Timestamp.fromMillis(since))),
        );
        let max = since;
        changed[c] = snap.docs.map((d) => {
          const data = d.data();
          const ts = data.syncedAt instanceof Timestamp ? data.syncedAt.toMillis() : 0;
          if (ts > max) max = ts;
          if (data._by !== deviceId) foreign++;
          if (typeof data._v === 'number' && data._v > newest) newest = data._v;
          return data._deleted ? { id: data.id, _deleted: true } : clean(c, data);
        });
        if (max > since) kv.set(key, String(max));
      }),
    );
    if (newest > version) {
      outdated = true;
      kv.set(seenKey, String(Math.max(newest, Number(kv.get(seenKey)) || 0)));
    }
    return foreign;
  }

  return {
    async get(c, id) {
      return /** @type {any} */ (await cachedDoc(c, id));
    },

    async getMany(c, ids) {
      return /** @type {any} */ (Promise.all(ids.map((id) => cachedDoc(c, id))));
    },

    async list(c) {
      const snap = await getDocsFromCache(coll(c));
      return /** @type {any} */ (snap.docs.map((d) => clean(c, d.data())).filter(Boolean));
    },

    async query(c, field, value) {
      if (!INDEXES[c]?.includes(field)) throw new Error(`No index ${c}.${field}`);
      const snap = await getDocsFromCache(query(coll(c), where(field, '==', value)));
      return /** @type {any} */ (snap.docs.map((d) => clean(c, d.data())).filter(Boolean));
    },

    async write(ops) {
      if (ops.length === 0) return;
      if (outdated) throw new OutdatedError(opts.outdatedMessage);
      for (const op of ops) {
        if (op.type === 'put' && (op.doc.id === undefined || op.doc.id === null))
          throw new Error('Document without id');
      }
      // A Firestore batch holds at most 500 writes; larger writes (deleting a big
      // deck, undoing it) go out as several batches, each atomic on its own.
      /** @type {import('firebase/firestore').WriteBatch[]} */
      const batches = [];
      let batch = writeBatch(db);
      let inBatch = 0;
      let writes = 0;
      /** @param {number} cost */
      const room = (cost) => {
        if (inBatch + cost > MAX_BATCH_WRITES) {
          batches.push(batch);
          batch = writeBatch(db);
          inBatch = 0;
        }
        inBatch += cost;
        writes += cost;
      };
      for (const op of ops) {
        const r = ref(op.collection, op.type === 'put' ? op.doc.id : op.id);
        if (op.type === 'delete') {
          room(1);
          batch.set(r, {
            id: op.id,
            _deleted: true,
            _by: deviceId,
            _v: version,
            _at: serverTimestamp(),
            updatedAt: now(),
            syncedAt: serverTimestamp(),
          });
        } else if (op.collection === 'cards') {
          const { revlog = [], ...rest } = op.doc;
          /** @type {Record<string, any>} */
          const data = {
            ...rest,
            _rl: revlog.length,
            _deleted: false,
            _by: deviceId,
            _v: version,
            _at: serverTimestamp(),
            syncedAt: serverTimestamp(),
          };
          // merge revlog entries from all devices
          if (revlog.length) data.revlog = arrayUnion(...revlog);
          // set + arrayRemove of one card stay in the same batch
          room(op.revlogRemove?.length ? 2 : 1);
          batch.set(r, data, { merge: true });
          if (op.revlogRemove?.length) batch.update(r, { revlog: arrayRemove(...op.revlogRemove) });
        } else {
          room(1);
          batch.set(r, {
            ...op.doc,
            _deleted: false,
            _by: deviceId,
            _v: version,
            _at: serverTimestamp(),
            syncedAt: serverTimestamp(),
          });
        }
      }
      batches.push(batch);
      countWrites(writes);
      // Local cache is updated synchronously by commit(); the server ack may take
      // until the device is back online, so it is tracked but not awaited.
      for (const b of batches) {
        const p = b.commit();
        inflight.add(p);
        p.catch((e) => opts.onWriteError?.(e)).finally(() => {
          inflight.delete(p);
          notify();
        });
      }
      notify();
    },

    async clear() {
      await terminate(db);
      await clearIndexedDbPersistence(db).catch(() => {});
      for (const c of COLLECTIONS) kv.remove(`sync:${uid}:${c}`);
    },

    close() {
      terminate(db);
    },

    /**
     * Fetch documents changed on the server since the last pull, per collection.
     * Results land in the local cache; the changed docs (including soft-deleted
     * ones, as {id, _deleted: true}) are returned for reconciliation, with the
     * number of them that another device wrote (`foreign`).
     */
    async pull() {
      /** @type {Record<string, any[]>} */
      const changed = {};
      let foreign;
      try {
        foreign = await pullAll(changed);
      } catch (e) {
        // denied access is not a connection problem
        if (/** @type {any} */ (e)?.code !== 'permission-denied') {
          reachable = false;
          notify();
        }
        throw e;
      }
      lastPull = now();
      online = true;
      reachable = true;
      notify();
      return { changed: /** @type {any} */ (changed), foreign };
    },

    /** True once this device has completed a pull (its cache holds the collection). */
    hasSynced() {
      return COLLECTIONS.some((c) => kv.get(`sync:${uid}:${c}`) !== null);
    },

    status,

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /**
     * A newer data version was seen outside a pull (a newer deploy's version.json):
     * stop writing now, before its data arrives.
     * @param {number} v
     */
    noteDataVersion(v) {
      if (!(v > version)) return;
      outdated = true;
      kv.set(seenKey, String(Math.max(v, Number(kv.get(seenKey)) || 0)));
      notify();
    },

    writesToday() {
      return Number(kv.get(dayKey())) || 0;
    },

    /** Wait for pending writes (tests). */
    async flush() {
      await Promise.allSettled([...inflight]);
    },
  };
}

/** In-memory key/value store (tests); the app passes a localStorage wrapper. */
export function memoryKeyValue() {
  /** @type {Map<string, string>} */
  const m = new Map();
  return {
    /** @param {string} k */
    get: (k) => m.get(k) ?? null,
    /** @param {string} k @param {string} v */
    set: (k, v) => void m.set(k, v),
    /** @param {string} k */
    remove: (k) => void m.delete(k),
  };
}

/** localStorage-backed key/value store (per device; losing it only forces a full pull). */
export function localKeyValue() {
  return {
    /** @param {string} k */
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    /** @param {string} k @param {string} v */
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // storage unavailable; next pull is a full pull
      }
    },
    /** @param {string} k */
    remove: (k) => {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore
      }
    },
  };
}
