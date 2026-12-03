/**
 * /api/push-test: a test notification on request from Settings (SPEC §12.1).
 * Today's reminder text, without the day / hour / condition checks and without
 * marking the day as sent. Only for a signed-in, allowed account: the uid comes
 * from the verified Firebase ID token, so nobody can send to someone else's devices.
 */
import { verifyFirebaseToken } from '../lib/firebase-token.mjs';
import { deliver, testMessage } from '../lib/reminders.mjs';
import { allowedUids, pushSender, pushStore } from '../lib/push-services.mjs';

/** @param {number} status @param {object} body */
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/**
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   verifyToken?: (token: string, projectId: string) => Promise<string>,
 *   store?: any,
 *   send?: (sub: any, payload: string) => Promise<unknown>,
 *   now?: () => number,
 * }} [deps]
 */
export function createPushTestHandler(deps = {}) {
  const env = deps.env ?? process.env;
  const verifyToken = deps.verifyToken ?? verifyFirebaseToken;
  const now = deps.now ?? (() => Date.now());

  /** @param {Request} req */
  return async function handler(req) {
    if (req.method !== 'POST') return json(405, { error: 'method' });
    const projectId = env.FIREBASE_PROJECT_ID;
    if (!projectId) return json(500, { error: 'not_configured' });
    const auth = req.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    let uid;
    try {
      uid = await verifyToken(token, projectId);
    } catch (e) {
      console.warn('[push-test] token rejected:', /** @type {any} */ (e)?.code ?? e);
      return json(401, { error: 'unauthenticated' });
    }
    if (!allowedUids(env).includes(uid)) {
      console.warn('[push-test] uid not in ALLOWED_UIDS:', uid);
      return json(403, { error: 'forbidden' });
    }

    let store;
    let send;
    try {
      store = deps.store ?? pushStore(env);
      send = deps.send ?? pushSender(env);
    } catch (e) {
      console.error('[push-test]', e);
      return json(500, { error: 'not_configured' });
    }
    const doc = await store.getPushDoc(uid);
    const subs = doc?.subscriptions ?? {};
    if (!Object.keys(subs).length) return json(200, { sent: 0, removed: 0, failed: 0 });
    const result = await deliver({
      store,
      send,
      uid,
      subscriptions: subs,
      message: testMessage(doc, now()),
      log: (m) => console.warn(m),
    });
    return json(200, result);
  };
}

export default createPushTestHandler();
