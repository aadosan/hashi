/**
 * AI assistant (SPEC §11): calls /api/ai with the Firebase ID token, caches the
 * preset actions in aiCache (synced, keyed by hash(noteId + action + language +
 * field content)), and reports failures as typed errors for the panel.
 */
import { cacheKeySource } from '../core/ai/context.js';
import { createSseParser } from '../core/ai/sse.js';

/** @typedef {import('../core/ai/context.js').AiContext} AiContext */
/** @typedef {import('../core/ai/context.js').AiAction} AiAction */
/** @typedef {import('../core/ai/prompt.js').AiTurn} AiTurn */

/**
 * @typedef {object} AiCacheEntry
 * @property {string} id         sha-256 hex of cacheKeySource
 * @property {number} noteId
 * @property {AiAction} action
 * @property {string} language
 * @property {string} markdown
 * @property {string} model
 * @property {number} createdAt
 * @property {number} updatedAt
 */

/**
 * 'offline': no connection; 'auth': signed out or not allowed; 'rate_limited':
 * Gemini quota; 'busy': Gemini overloaded (503); 'timeout'; 'not_configured': Netlify env vars missing; 'key_refused': Azure refused the speech key; 'failed': anything else.
 */
export class AiError extends Error {
  /** @param {'offline' | 'auth' | 'rate_limited' | 'busy' | 'timeout' | 'not_configured' | 'key_refused' | 'failed'} code @param {string} [detail] */
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/** @param {string} text */
export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{
 *   storage: import('../storage/interface.js').Storage,
 *   getIdToken: (() => Promise<string>) | null,
 *   now?: () => number,
 *   fetchImpl?: typeof fetch,
 *   endpoint?: string,
 *   isOnline?: () => boolean,
 *   getModelChoice?: () => Promise<import('../core/ai/models.js').AiModelChoice>,
 * }} deps  getIdToken is null in local-only mode (no account: AI unavailable)
 */
export function createAiService(deps) {
  const now = deps.now ?? (() => Date.now());
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const endpoint = deps.endpoint ?? '/api/ai';
  const isOnline = deps.isOnline ?? (() => navigator.onLine);
  const getModelChoice = deps.getModelChoice ?? (async () => /** @type {const} */ ('auto'));

  /**
   * @param {AiAction} action
   * @param {AiContext} context
   * @param {AiTurn[]} turns
   * @returns {Promise<{markdown: string, model: string, fallback?: boolean}>}
   */
  async function call(action, context, turns) {
    return post(
      { action, context, turns, modelChoice: await getModelChoice() },
      (data) => typeof data?.markdown === 'string',
    );
  }

  /**
   * Streamed answer (SSE from the function, core/ai/sse.js): `onText` gets the
   * whole text so far after each piece. Falls back to a plain JSON answer when the
   * server does not stream. A stop (`signal`) resolves with what came so far.
   * @param {AiAction} action
   * @param {AiContext} context
   * @param {AiTurn[]} turns
   * @param {(text: string) => void} onText
   * @param {AbortSignal} [signal]
   * @returns {Promise<{markdown: string, model: string, fallback?: boolean, stopped?: boolean}>}
   */
  async function callStream(action, context, turns, onText, signal) {
    const body = { action, context, turns, modelChoice: await getModelChoice(), stream: true };
    const res = await request(body, signal);
    if (!res.ok || !/event-stream/.test(res.headers.get('content-type') ?? '')) {
      const data = await readJson(res);
      if (res.ok && typeof data?.markdown === 'string') {
        onText(data.markdown);
        return data;
      }
      throw errorOf(res, data);
    }
    let text = '';
    /** @type {any} */
    let end = null;
    const parser = createSseParser((data) => {
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      if (typeof event.text === 'string') {
        text += event.text;
        onText(text);
      } else if (event.done || event.error) end = event;
    });
    const decoder = new TextDecoder();
    const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.end();
    } catch {
      if (signal?.aborted && text) return { markdown: text, model: '', stopped: true };
      if (signal?.aborted) throw new AiError('failed', 'stopped');
      throw new AiError('offline');
    }
    if (end?.done) return { markdown: text, model: end.model, fallback: end.fallback };
    const code = end?.error;
    if (code === 'timeout') throw new AiError('timeout');
    // the answer broke off
    throw new AiError('failed', code ?? 'incomplete');
  }

  /** @param {object} body @param {AbortSignal} [signal] */
  async function request(body, signal) {
    if (!deps.getIdToken) throw new AiError('auth', 'local mode');
    if (!isOnline()) throw new AiError('offline');
    let token;
    try {
      token = await deps.getIdToken();
    } catch (e) {
      // token refresh needs the network
      throw new AiError(
        /** @type {any} */ (e)?.code === 'auth/network-request-failed' ? 'offline' : 'auth',
      );
    }
    try {
      return await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      if (signal?.aborted) throw new AiError('failed', 'stopped');
      throw new AiError('offline');
    }
  }

  /** @param {Response} res */
  async function readJson(res) {
    try {
      return await res.json();
    } catch {
      return null; // HTML error page (e.g. function missing in `vite preview`)
    }
  }

  /** @param {Response} res @param {any} data */
  function errorOf(res, data) {
    const code = data?.error;
    if (res.status === 401 || res.status === 403) return new AiError('auth', code);
    if (code === 'rate_limited' || res.status === 429) return new AiError('rate_limited');
    if (code === 'timeout') return new AiError('timeout');
    if (code === 'busy') return new AiError('busy');
    if (code === 'not_configured') return new AiError('not_configured');
    return new AiError('failed', `${res.status} ${code ?? ''}`.trim());
  }

  /**
   * POST to the AI function and map errors.
   * @param {object} body
   * @param {(data: any) => boolean} valid
   * @returns {Promise<any>}
   */
  async function post(body, valid) {
    const res = await request(body);
    const data = await readJson(res);
    if (res.ok && valid(data)) return data;
    throw errorOf(res, data);
  }

  return {
    available: deps.getIdToken !== null,

    /**
     * "Add with AI": fields, deck and place for new notes (core/ai/add-card.js).
     * `turns` continue the conversation (follow-up requests).
     * @param {string} input
     * @param {import('../core/ai/add-card.js').AddDeck[]} decks
     * @param {import('../core/ai/add-card.js').AddTurn[]} [turns]
     * @param {AiContext['language']} [meaning]  language of the Meaning fields (Settings.aiLanguage)
     * @param {boolean} [katakana]  Pronunciation in katakana (else IPA)
     * @returns {Promise<{suggestions: import('../core/ai/add-card.js').AddSuggestion[], message: string, model: string, dropped?: number}>}
     */
    async suggestCard(input, decks, turns = [], meaning = 'EN', katakana = false) {
      const modelChoice = await getModelChoice();
      return post({ action: 'add', input, decks, turns, modelChoice, meaning, katakana }, (data) =>
        Array.isArray(data?.suggestions),
      );
    },

    /**
     * Preset action ('explain' | 'examples' | 'kanji' | 'grammar' | 'improve') for a saved note, from the cache
     * unless `regenerate`. Without a noteId (Add screen) nothing is cached.
     * @param {Exclude<AiAction, 'ask'>} action
     * @param {AiContext} context
     * With `onText` the answer streams (`signal` stops it; a stopped answer is not cached).
     * @param {{noteId?: number | null, regenerate?: boolean, onText?: (text: string) => void, signal?: AbortSignal}} [o]
     * @returns {Promise<{markdown: string, cached: boolean, model?: string, fallback?: boolean, stopped?: boolean}>}
     */
    async preset(action, context, o = {}) {
      const noteId = o.noteId ?? null;
      const id = noteId === null ? null : await sha256Hex(cacheKeySource(noteId, action, context));
      if (id && !o.regenerate) {
        const hit = /** @type {AiCacheEntry | undefined} */ (await deps.storage.get('aiCache', id));
        if (hit) return { markdown: hit.markdown, cached: true, model: hit.model };
      }
      const { markdown, model, fallback, stopped } = o.onText
        ? await callStream(action, context, [], o.onText, o.signal)
        : await call(action, context, []);
      if (stopped) return { markdown, cached: false, model, stopped };
      if (id && noteId !== null) {
        const t = now();
        /** @type {AiCacheEntry} */
        const doc = {
          id,
          noteId,
          action,
          language: context.language,
          markdown,
          model,
          createdAt: t,
          updatedAt: t,
        };
        await deps.storage.write([{ type: 'put', collection: 'aiCache', doc }]);
      }
      return { markdown, cached: false, model, fallback };
    },

    /**
     * Free question with the conversation so far (multi-turn within one card).
     * Not cached.
     * @param {AiContext} context
     * @param {AiTurn[]} turns  ending with the user's question
     * @param {{onText?: (text: string) => void, signal?: AbortSignal}} [o]  stream the answer
     */
    async ask(context, turns, o = {}) {
      if (o.onText) return callStream('ask', context, turns, o.onText, o.signal);
      return call('ask', context, turns);
    },
  };
}

/** @typedef {ReturnType<typeof createAiService>} AiService */
