/**
 * Streak document users/{uid}/meta/streak: `days` = cleared study days
 * (dayNumber of the real study day). Appended with arrayUnion, so devices that
 * clear days while offline merge instead of overwriting each other. Not a
 * synced collection: read live (from the cache offline), like meta/push.
 * No updatedAt: the rules' last-write-wins check would reject a union from a
 * device whose clock is behind, and a union cannot lose data anyway.
 */
import { arrayUnion, doc, getDoc, getDocFromCache, setDoc } from 'firebase/firestore';
import { cleanDays } from '../streak-local.js';

/**
 * Offline, Firestore queues a write and its promise waits for the server; the
 * caller does not wait for that.
 * @param {Promise<unknown>} p
 * @param {number} [ms]
 */
function settled(p, ms = 4000) {
  return Promise.race([p.then(() => undefined), new Promise((r) => setTimeout(r, ms))]);
}

/**
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} uid
 * @returns {import('../streak-local.js').StreakStore}
 */
export function createStreakDoc(db, uid) {
  const ref = doc(db, 'users', uid, 'meta', 'streak');
  return {
    async read() {
      // the installed iOS app can report online without a connection: fall
      // back to the cache instead of waiting for the server
      const fromCache = () => getDocFromCache(ref).catch(() => null);
      const snap = await Promise.race([
        getDoc(ref).catch(fromCache),
        new Promise((r) => setTimeout(r, 3000)).then(fromCache),
      ]);
      return cleanDays(snap?.exists() ? snap.data().days : []);
    },
    async add(days) {
      if (!days.length) return;
      await settled(setDoc(ref, { days: arrayUnion(...days) }, { merge: true }));
    },
  };
}
