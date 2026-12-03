/**
 * Firebase initialization (SPEC §2, §9.1): Auth (Google sign-in) and Firestore
 * with a persistent multi-tab local cache. Tests use a memory cache and the emulators.
 *
 * Auth is created without a popup/redirect resolver: with one, initialization
 * first checks for a pending redirect result by loading an iframe from
 * authDomain, which never finishes offline and blocks onAuthStateChanged.
 * The sign-in screen passes `browserPopupRedirectResolver` explicitly instead.
 */
import { initializeApp, deleteApp } from 'firebase/app';
import {
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  connectAuthEmulator,
} from 'firebase/auth';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  connectFirestoreEmulator,
} from 'firebase/firestore';

/**
 * @typedef {object} FirebaseConfig
 * @property {string} apiKey
 * @property {string} authDomain
 * @property {string} projectId
 * @property {string} appId
 * @property {string} [messagingSenderId]
 */

/** Config from Vite env, or null when the project is not configured (local-only mode). */
export function configFromEnv() {
  const env = import.meta.env;
  if (!env.VITE_FIREBASE_API_KEY || !env.VITE_FIREBASE_PROJECT_ID) return null;
  return {
    apiKey: env.VITE_FIREBASE_API_KEY,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    appId: env.VITE_FIREBASE_APP_ID,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  };
}

/**
 * Make Auth's own requests fail fast while the app starts. On startup Auth
 * refreshes the token and reloads the signed-in user over the network. The
 * installed iOS app reports `navigator.onLine === true` in airplane mode, so
 * those requests hang until Auth's 30 s timeout, and Firestore (which waits for
 * the first auth state) cannot read even its local cache meanwhile. A failed
 * reload keeps the cached user, so a short timeout is safe. Returns a function
 * that restores normal behavior once the first auth state is known.
 * @param {number} ms
 */
export function failFastAuthRequests(ms) {
  const original = globalThis.fetch;
  let active = true;
  /** @type {typeof fetch} */
  const wrapped = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!active || !/identitytoolkit|securetoken/.test(url)) return original(input, init);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    init?.signal?.addEventListener('abort', () => ctrl.abort());
    return original(input, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(timer));
  };
  globalThis.fetch = wrapped;
  return () => {
    active = false;
    if (globalThis.fetch === wrapped) globalThis.fetch = original;
  };
}

/**
 * @param {FirebaseConfig} config
 * @param {{name?: string, cache?: 'persistent' | 'memory', emulator?: {host: string, firestorePort: number, authPort: number}}} [opts]
 */
export function initFirebase(config, opts = {}) {
  const app = initializeApp(config, opts.name);
  const db = initializeFirestore(app, {
    localCache:
      opts.cache === 'memory'
        ? memoryLocalCache()
        : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    ignoreUndefinedProperties: true,
  });
  const auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  });
  if (opts.emulator) {
    connectFirestoreEmulator(db, opts.emulator.host, opts.emulator.firestorePort);
    connectAuthEmulator(auth, `http://${opts.emulator.host}:${opts.emulator.authPort}`, {
      disableWarnings: true,
    });
  }
  return { app, db, auth, dispose: () => deleteApp(app) };
}
