/**
 * Real dependencies of the reminder functions: Firestore over REST with a
 * service account, and web-push with VAPID keys. Secrets only from the Netlify
 * environment, never from the repository:
 *   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY (service account JSON)
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY
 *   ALLOWED_UIDS  the accounts whose reminders are checked
 */
import webpush from 'web-push';
import { firestoreRest, serviceAccountToken } from './firestore-rest.mjs';

/** @param {Record<string, string | undefined>} env @param {string} name */
function need(env, name) {
  const v = env[name];
  if (!v) throw new Error(`Missing environment variable ${name} in Netlify`);
  return v;
}

/** @param {Record<string, string | undefined>} env */
export function allowedUids(env) {
  return (env.ALLOWED_UIDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** @param {string} uid */
const pushPath = (uid) => `users/${encodeURIComponent(uid)}/meta/push`;

/** @param {Record<string, string | undefined>} env */
export function pushStore(env) {
  const db = firestoreRest({
    projectId: need(env, 'FIREBASE_PROJECT_ID'),
    getToken: serviceAccountToken({
      clientEmail: need(env, 'FIREBASE_CLIENT_EMAIL'),
      privateKey: need(env, 'FIREBASE_PRIVATE_KEY'),
    }),
  });
  return {
    /** @param {string} uid */
    getPushDoc: (uid) => db.get(pushPath(uid)),
    /** @param {string} uid @returns {Promise<number[]>} */
    getStreakDays: async (uid) => {
      const doc = await db.get(`users/${encodeURIComponent(uid)}/meta/streak`);
      return Array.isArray(doc?.days) ? doc.days.filter((d) => Number.isInteger(d)) : [];
    },
    // single fields: settings and subscriptions saved meanwhile by the app stay
    /** @param {string} uid @param {string} slot  "yyyy-mm-dd@hh" */
    markSent: (uid, slot) =>
      db.update(pushPath(uid), [['lastSent'], ['lastSentAt']], {
        lastSent: slot,
        lastSentAt: Date.now(),
      }),
    /** @param {string} uid @param {string} subId */
    removeSubscription: (uid, subId) => db.update(pushPath(uid), [['subscriptions', subId]], {}),
  };
}

/** @param {Record<string, string | undefined>} env */
export function pushSender(env) {
  // the subject identifies the sender to push services: the site URL (Netlify sets URL)
  webpush.setVapidDetails(
    env.URL ?? 'https://localhost',
    need(env, 'VAPID_PUBLIC_KEY'),
    need(env, 'VAPID_PRIVATE_KEY'),
  );
  // TTL: a reminder a few hours late still makes sense, one from yesterday does not
  return (/** @type {any} */ sub, /** @type {string} */ payload) =>
    webpush.sendNotification(
      /** @type {any} */ ({ endpoint: sub.endpoint, keys: sub.keys }),
      payload,
      {
        TTL: 6 * 3600,
        urgency: 'normal',
      },
    );
}
