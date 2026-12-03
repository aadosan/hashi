/**
 * /api/ai: Gemini proxy for the AI assistant (SPEC §11).
 *
 * - Verifies the Firebase ID token (Bearer) with jose against Google's securetoken
 *   JWKS: signature, aud = FIREBASE_PROJECT_ID, iss, exp.
 * - Allows only uids in ALLOWED_UIDS.
 * - Calls Gemini generateContent with the account's key: its own from GEMINI_KEYS
 *   ("uid=key" pairs, comma-separated, so each account has its own free-tier
 *   quota), else GEMINI_TEXT_API_KEY (a free-tier key: the assistant fits in its
 *   quotas; there is no paid Gemini key). Models: GEMINI_MODEL
 *   ("strong") and the optional GEMINI_FALLBACK_MODEL ("lite"), each a
 *   comma-separated list, best first, chained by
 *   src/core/ai/models.js from the action and the user's choice. When a model
 *   is over its quota (429), still busy after one retry (503) or has not started
 *   answering in time (on the free tier some models never answer: the request
 *   just hangs), the next model in the chain answers; a model that hung is
 *   skipped for a while.
 * - Returns {markdown, model, fallback}. Errors are {error: code} with an HTTP
 *   status; the client maps the code to a message (429 from every model ->
 *   'rate_limited', 503 -> 'busy').
 *
 * The key never reaches the browser. Netlify Functions v2 (Request -> Response).
 */
import { verifyFirebaseToken } from '../lib/firebase-token.mjs';
import { answerText, chunkText, geminiRequest, parseAiRequest } from '../../src/core/ai/prompt.js';
import { createSseParser, sseEvent } from '../../src/core/ai/sse.js';
import { modelChain, modelList } from '../../src/core/ai/models.js';
import {
  addSchema,
  addCardRequest,
  parseAddReply,
  parseAddRequest,
} from '../../src/core/ai/add-card.js';

export { verifyFirebaseToken };

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/** Below the Netlify synchronous function limit, so the client gets a clear error. */
const GEMINI_TIMEOUT_MS = 25_000;
const MAX_OUTPUT_TOKENS = 2048;
/** Gemini answers 503 "high demand" in short spikes; one retry usually succeeds. */
const BUSY_RETRY_MS = 1500;
/**
 * How long a model may take to start answering before the next one is asked
 * (not for the last model of the chain). A stream starts within seconds; a
 * whole answer ("Add with AI": up to 10 notes of JSON) takes longer.
 */
const MODEL_START_MS = { stream: 8_000, whole: 15_000 };
/** A model that hung is skipped this long (per function instance). */
const HUNG_SKIP_MS = 15 * 60_000;

/** Models that hung, by name: skipped until then. @type {Map<string, number>} */
const hungUntil = new Map();

/** @param {number} status @param {object} body */
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/** A model did not start answering within MODEL_START_MS. */
class ModelHung extends Error {}

/** Forgets the models that hung (tests). */
export const resetHungModels = () => hungUntil.clear();

/**
 * The Gemini key of an account: its own from GEMINI_KEYS, else the shared one.
 * @param {string} uid
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function geminiKeyFor(uid, env) {
  for (const pair of (env.GEMINI_KEYS ?? '').split(',')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === uid) return pair.slice(at + 1).trim() || null;
  }
  return env.GEMINI_TEXT_API_KEY || null;
}

/**
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   verifyToken?: (token: string, projectId: string) => Promise<string>,
 *   fetchImpl?: typeof fetch,
 *   busyRetryMs?: number,
 *   startMs?: number,
 *   now?: () => number,
 * }} [deps]
 */
export function createAiHandler(deps = {}) {
  const env = deps.env ?? process.env;
  const verifyToken = deps.verifyToken ?? verifyFirebaseToken;
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const now = deps.now ?? (() => Date.now());

  /** @param {Request} req */
  return async function handler(req) {
    if (req.method !== 'POST') return json(405, { error: 'method' });
    const projectId = env.FIREBASE_PROJECT_ID;
    const anyKey = env.GEMINI_TEXT_API_KEY || env.GEMINI_KEYS;
    const strong = modelList(env.GEMINI_MODEL);
    const allowed = (env.ALLOWED_UIDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!projectId || !anyKey || strong.length === 0 || allowed.length === 0)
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
    const apiKey = geminiKeyFor(uid, env);
    if (!apiKey) return json(500, { error: 'not_configured' });

    let body;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'bad_request' });
    }
    // "Add with AI": structured JSON answer instead of Markdown
    const adding = body?.action === 'add';
    // assistant answers can stream (SSE): text reaches the app as Gemini writes it
    const streaming = !adding && body?.stream === true;
    /** @type {any} */
    let request;
    /** @type {string[]} */
    let chain;
    /** @type {import('../../src/core/ai/add-card.js').AddDeck[]} */
    let offered = [];
    const models = { strong, lite: modelList(env.GEMINI_FALLBACK_MODEL) };
    if (adding) {
      const add = parseAddRequest(body);
      if (!add.ok) return json(400, { error: 'bad_request', detail: add.error });
      request = addCardRequest(add.input, add.decks, add.turns, add.meaning, add.katakana);
      offered = add.decks;
      // filling fields in the deck's conventions needs the strong models
      chain = modelChain('ask', body.modelChoice === 'lite' ? 'lite' : 'strong', models);
    } else {
      const parsed = parseAiRequest(body);
      if (!parsed.ok) return json(400, { error: 'bad_request', detail: parsed.error });
      request = geminiRequest(parsed.action, parsed.context, parsed.turns);
      chain = modelChain(parsed.action, parsed.modelChoice, models);
    }
    // one deadline for the whole chain, below the Netlify function limit
    const signal = AbortSignal.timeout(GEMINI_TIMEOUT_MS);

    /** @param {string} model @param {AbortSignal} attempt */
    const send = (model, attempt) => {
      /** @type {Record<string, unknown>} */
      const generationConfig = adding
        ? {
            // up to 10 notes of JSON
            maxOutputTokens: 4 * MAX_OUTPUT_TOKENS,
            responseMimeType: 'application/json',
            responseSchema: addSchema(offered),
          }
        : { maxOutputTokens: MAX_OUTPUT_TOKENS };
      // Gemini 3 models think by default; a low level keeps answers fast
      if (/^gemini-3/.test(model)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
      const method = streaming ? 'streamGenerateContent?alt=sse' : 'generateContent';
      return fetchImpl(`${GEMINI_URL}/${encodeURIComponent(model)}:${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({ ...request, generationConfig }),
        signal: AbortSignal.any([signal, attempt]),
      });
    };

    /**
     * Sends to a model; unless it is the last one, it must start answering in
     * time. The limit ends when the answer starts (a stream goes on).
     * @param {string} model
     * @param {boolean} last
     */
    const sendWithin = async (model, last) => {
      const start = new AbortController();
      const timer = last
        ? undefined
        : setTimeout(
            () => start.abort(new DOMException('model start', 'TimeoutError')),
            deps.startMs ?? (streaming ? MODEL_START_MS.stream : MODEL_START_MS.whole),
          );
      try {
        return await send(model, start.signal);
      } catch (e) {
        if (start.signal.aborted && !signal.aborted) throw new ModelHung();
        throw e;
      } finally {
        clearTimeout(timer);
      }
    };

    // models that hung lately are skipped, unless every one of them did
    const fresh = chain.filter((m) => (hungUntil.get(m) ?? 0) <= now());
    const tries = fresh.length ? fresh : chain;

    /** @type {Response | null} */
    let res = null;
    let model = chain[0];
    for (const [i, candidate] of tries.entries()) {
      model = candidate;
      const last = i === tries.length - 1;
      try {
        res = await sendWithin(model, last);
        if (res.status === 503) {
          await new Promise((r) => setTimeout(r, deps.busyRetryMs ?? BUSY_RETRY_MS));
          res = await sendWithin(model, last);
        }
      } catch (e) {
        if (e instanceof ModelHung) {
          hungUntil.set(model, now() + HUNG_SKIP_MS);
          console.warn('[ai]', model, 'did not start answering -> next model');
          res = null;
          continue;
        }
        const timedOut = /** @type {any} */ (e)?.name === 'TimeoutError';
        return json(timedOut ? 504 : 502, { error: timedOut ? 'timeout' : 'upstream' });
      }
      // over quota or overloaded: the next model in the chain
      if (res.status !== 429 && res.status !== 503) break;
      console.warn('[ai]', model, res.status, '-> next model');
    }
    if (!res) return json(500, { error: 'not_configured' });
    if (res.status === 429) return json(429, { error: 'rate_limited' });
    if (res.status === 503) return json(503, { error: 'busy' });
    if (!res.ok) {
      console.error('[ai] Gemini', model, res.status, (await res.text()).slice(0, 500));
      return json(502, { error: 'upstream', status: res.status });
    }
    if (streaming && res.body)
      return streamAnswer(res.body, { model, fallback: model !== chain[0] });
    const text = answerText(await res.json());
    if (adding) {
      const reply = parseAddReply(text, offered);
      if (!reply) return json(502, { error: 'empty' });
      return json(200, {
        suggestions: reply.items,
        message: reply.message,
        dropped: reply.dropped,
        model,
        fallback: model !== chain[0],
      });
    }
    const markdown = text;
    if (!markdown) return json(502, { error: 'empty' });
    return json(200, { markdown, model, fallback: model !== chain[0] });
  };
}

/**
 * Pass Gemini's SSE stream on as our own: {text} events with the new text, then
 * {done, model, fallback}; {error} when it breaks off or gave no text. The app
 * reads it with core/ai/sse.js.
 * @param {ReadableStream<Uint8Array>} upstream
 * @param {{model: string, fallback: boolean}} meta
 */
export function streamAnswer(upstream, meta) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (/** @type {object} */ payload) =>
        controller.enqueue(encoder.encode(sseEvent(payload)));
      let any = false;
      const parser = createSseParser((data) => {
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          return;
        }
        const text = chunkText(chunk);
        if (text) {
          any = true;
          send({ text });
        }
      });
      try {
        for await (const bytes of /** @type {any} */ (upstream))
          parser.push(decoder.decode(bytes, { stream: true }));
        parser.end();
        send(any ? { done: true, ...meta } : { error: 'empty' });
      } catch (e) {
        const timedOut = /** @type {any} */ (e)?.name === 'TimeoutError';
        send({ error: timedOut ? 'timeout' : 'upstream' });
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  });
}

export default createAiHandler();
