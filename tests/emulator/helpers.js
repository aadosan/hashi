/**
 * Firestore emulator helpers (started by scripts/test-emulator.mjs). Users are
 * simulated with mock auth tokens, so no Auth emulator or real project is involved.
 */
import { initializeApp, deleteApp } from 'firebase/app';
import {
  initializeFirestore,
  memoryLocalCache,
  connectFirestoreEmulator,
} from 'firebase/firestore';
import {
  createFirestoreStorage,
  memoryKeyValue,
} from '../../src/storage/firestore/firestore-storage.js';

export const PROJECT_ID = 'demo-hashi';
const PORT = Number(process.env.FIRESTORE_EMULATOR_PORT || 8085);

let appCount = 0;

/**
 * A client (one "device") signed in as the given user id.
 * @param {string} uid
 * @param {{now?: () => number, version?: number, keyValue?: ReturnType<typeof memoryKeyValue>}} [opts]
 */
export async function client(uid, opts = {}) {
  const app = initializeApp(
    { projectId: PROJECT_ID, apiKey: 'demo-key', appId: 'demo' },
    `client-${++appCount}`,
  );
  const db = initializeFirestore(app, {
    localCache: memoryLocalCache(),
    ignoreUndefinedProperties: true,
  });
  connectFirestoreEmulator(db, '127.0.0.1', PORT, { mockUserToken: { sub: uid, user_id: uid } });
  const storage = createFirestoreStorage(db, uid, {
    keyValue: opts.keyValue ?? memoryKeyValue(),
    now: opts.now,
    version: opts.version,
  });
  return { app, db, uid, storage, dispose: () => deleteApp(app) };
}

/** Unique user id per test. */
export const uniqueUid = () => `u${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
