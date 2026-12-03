/**
 * /api/tts: pronunciation of a word, phrase or assistant answer with Azure AI
 * Speech (src/core/ai/tts.js). Same access checks as /api/ai: a Firebase ID
 * token (Bearer, verified with jose) of a uid in ALLOWED_UIDS.
 *
 * Azure: AZURE_SPEECH_KEY and AZURE_SPEECH_REGION (free tier F0: over its quota
 * Azure answers 429 and bills nothing). A refused key (401/403: wrong or
 * regenerated key, or a disabled Azure subscription, e.g. an expired free
 * account) is `key_refused`; missing variables are `not_configured`. The voice comes from the app's settings,
 * one of AZURE_VOICES. One retry on 429 (F0 also limits requests per minute).
 * Returns the audio as audio/mpeg (header x-tts-voice); errors are {error: code}
 * as in /api/ai. The app stores card audio, so a word is made once per button.
 */
import { verifyFirebaseToken } from '../lib/firebase-token.mjs';
import {
  AUDIO_TYPE,
  AZURE_OUTPUT_FORMAT,
  parseTtsRequest,
  ttsSsml,
} from '../../src/core/ai/tts.js';

const AZURE_TIMEOUT_MS = 15_000;
const BUSY_RETRY_MS = 1500;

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
 *   fetchImpl?: typeof fetch,
 *   busyRetryMs?: number,
 * }} [deps]
 */
export function createTtsHandler(deps = {}) {
  const env = deps.env ?? process.env;
  const verifyToken = deps.verifyToken ?? verifyFirebaseToken;
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));

  /** @param {Request} req */
  return async function handler(req) {
    if (req.method !== 'POST') return json(405, { error: 'method' });
    const projectId = env.FIREBASE_PROJECT_ID;
    const key = env.AZURE_SPEECH_KEY;
    const region = (env.AZURE_SPEECH_REGION ?? '').trim();
    const allowed = (env.ALLOWED_UIDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!projectId || !key || !/^[a-z0-9]+$/.test(region) || allowed.length === 0)
      return json(500, { error: 'not_configured' });

    const auth = req.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return json(401, { error: 'unauthenticated' });
    let uid;
    try {
      uid = await verifyToken(token, projectId);
    } catch {
      return json(401, { error: 'unauthenticated' });
    }
    if (!allowed.includes(uid)) return json(403, { error: 'forbidden' });

    let body;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'bad_request' });
    }
    const parsed = parseTtsRequest(body);
    if (!parsed.ok) return json(400, { error: 'bad_request', detail: parsed.error });
    const { voice } = parsed;
    const ssml = ttsSsml(parsed.item, voice);
    const signal = AbortSignal.timeout(AZURE_TIMEOUT_MS);

    const send = () =>
      fetchImpl(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: {
          'content-type': 'application/ssml+xml',
          'ocp-apim-subscription-key': key,
          'x-microsoft-outputformat': AZURE_OUTPUT_FORMAT,
          'user-agent': 'hashi',
        },
        body: ssml,
        signal,
      });

    let res;
    try {
      res = await send();
      if (res.status === 429 || res.status === 503) {
        await new Promise((r) => setTimeout(r, deps.busyRetryMs ?? BUSY_RETRY_MS));
        res = await send();
      }
    } catch (e) {
      const timedOut = /** @type {any} */ (e)?.name === 'TimeoutError';
      return json(timedOut ? 504 : 502, { error: timedOut ? 'timeout' : 'upstream' });
    }
    if (res.status === 429) return json(429, { error: 'rate_limited' });
    if (res.status === 503) return json(503, { error: 'busy' });
    if (res.status === 401 || res.status === 403) {
      // the key is set but refused: a wrong or regenerated key, or a disabled Azure subscription
      console.error('[tts] Azure refused the key', res.status);
      return json(502, { error: 'key_refused' });
    }
    if (!res.ok) {
      console.error('[tts] Azure', res.status, (await res.text()).slice(0, 500));
      return json(502, { error: 'upstream', status: res.status });
    }
    const audio = new Uint8Array(await res.arrayBuffer());
    if (!audio.length) return json(502, { error: 'empty' });
    return new Response(audio, {
      status: 200,
      headers: { 'content-type': AUDIO_TYPE, 'cache-control': 'no-store', 'x-tts-voice': voice },
    });
  };
}

export default createTtsHandler();
