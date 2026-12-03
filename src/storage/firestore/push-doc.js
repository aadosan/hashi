/**
 * Reminder document users/{uid}/meta/push (SPEC §12.1): settings (one set per
 * account), push subscriptions (one per device) and the card forecast. The
 * scheduled function reads it with a service account. It is not part of the
 * synced collections: it is read live and written field by field, so a device
 * never overwrites another device's subscription.
 *
 * Every client write carries updatedAt for the last-write-wins rule.
 */
import { doc, onSnapshot, setDoc, updateDoc, deleteField, FieldPath } from 'firebase/firestore';

/**
 * @typedef {object} PushSubscriptionEntry
 * @property {string} endpoint
 * @property {{p256dh: string, auth: string}} keys
 * @property {string} device   label for people ("iPhone (app)")
 * @property {number} createdAt
 */

/**
 * @typedef {object} PushDocData
 * @property {any} [settings]
 * @property {Record<string, PushSubscriptionEntry>} [subscriptions]
 * @property {import('../../core/reminders/reminders.js').Forecast} [forecast]
 * @property {string} [lastSent]
 */

/**
 * Offline, Firestore queues a write and its promise waits for the server; after
 * `ms` the caller is told it is pending instead.
 * @param {Promise<unknown>} p
 * @param {number} [ms]
 * @returns {Promise<'ok' | 'pending'>}
 */
function settled(p, ms = 4000) {
  return Promise.race([
    p.then(() => /** @type {const} */ ('ok')),
    new Promise((r) => setTimeout(() => r(/** @type {const} */ ('pending')), ms)),
  ]);
}

/**
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} uid
 * @param {{now?: () => number}} [o]
 */
export function createPushDoc(db, uid, o = {}) {
  const now = o.now ?? (() => Date.now());
  const ref = doc(db, 'users', uid, 'meta', 'push');
  return {
    /**
     * @param {(data: PushDocData | null) => void} cb  null until the document exists
     * @returns {() => void} unsubscribe
     */
    watch(cb) {
      return onSnapshot(
        ref,
        (snap) => cb(snap.exists() ? /** @type {PushDocData} */ (snap.data()) : null),
        (e) => console.warn('[reminders] read failed', e),
      );
    },
    /** @param {object} settings  the complete settings */
    saveSettings(settings) {
      return settled(
        setDoc(ref, { settings, updatedAt: now() }, { mergeFields: ['settings', 'updatedAt'] }),
      );
    },
    /** @param {import('../../core/reminders/reminders.js').Forecast} forecast  replaces the stored one */
    saveForecast(forecast) {
      return settled(
        setDoc(ref, { forecast, updatedAt: now() }, { mergeFields: ['forecast', 'updatedAt'] }),
      );
    },
    /** @param {string} id @param {PushSubscriptionEntry} entry */
    addSubscription(id, entry) {
      return settled(
        setDoc(ref, { subscriptions: { [id]: entry }, updatedAt: now() }, { merge: true }),
      );
    },
    /** @param {string} id */
    removeSubscription(id) {
      return settled(
        updateDoc(ref, new FieldPath('subscriptions', id), deleteField(), 'updatedAt', now()),
      );
    },
  };
}

/** @typedef {ReturnType<typeof createPushDoc>} PushDoc */
