import { beforeEach, describe, expect, it } from 'vitest';
import { createAiHandler, geminiKeyFor, resetHungModels } from '../../netlify/functions/ai.mjs';

beforeEach(() => resetHungModels());

const env = {
  FIREBASE_PROJECT_ID: 'proj',
  GEMINI_TEXT_API_KEY: 'key',
  GEMINI_MODEL: 'gemini-3.6-flash',
  ALLOWED_UIDS: 'me, other',
};
const context = {
  deck: 'D',
  kind: 'Basic',
  language: 'EN',
  fields: [{ name: 'Front', value: 'hi' }],
};

/** @param {object} [over] */
function setup(over = {}) {
  /** @type {any[]} */
  const calls = [];
  const handler = createAiHandler({
    env,
    verifyToken: async (token) => {
      if (token === 'good') return 'me';
      if (token === 'stranger') return 'someone';
      throw new Error('bad token');
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '**ok**' }] } }] }),
        { status: 200 },
      );
    },
    ...over,
  });
  return { handler, calls };
}

/** @param {string | null} token @param {any} body */
const post = (token, body) =>
  new Request('http://x/api/ai', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  });

describe('/api/ai', () => {
  it('uses GEMINI_TEXT_API_KEY, not the old GEMINI_API_KEY', async () => {
    /** @type {any[]} */
    const calls = [];
    const handler = createAiHandler({
      env: { ...env, GEMINI_TEXT_API_KEY: 'free', GEMINI_API_KEY: 'old' },
      verifyToken: async () => 'me',
      fetchImpl: async (url, init) => {
        calls.push(init);
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
          { status: 200 },
        );
      },
    });
    await handler(post('good', { action: 'explain', context }));
    expect(calls[0].headers['x-goog-api-key']).toBe('free');
  });

  it("uses an account's own key from GEMINI_KEYS", async () => {
    /** @type {any[]} */
    const calls = [];
    const handler = createAiHandler({
      env: { ...env, GEMINI_TEXT_API_KEY: 'shared', GEMINI_KEYS: 'other=hers, me = mine' },
      verifyToken: async (token) => (token === 'good' ? 'me' : 'other'),
      fetchImpl: async (url, init) => {
        calls.push(init);
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
          { status: 200 },
        );
      },
    });
    await handler(post('good', { action: 'explain', context }));
    await handler(post('hers', { action: 'explain', context }));
    expect(calls.map((c) => c.headers['x-goog-api-key'])).toEqual(['mine', 'hers']);
    expect(geminiKeyFor('nobody', { GEMINI_TEXT_API_KEY: 'shared', GEMINI_KEYS: 'me=mine' })).toBe(
      'shared',
    );
  });

  it('answers an allowed user with markdown and keeps the key on the server', async () => {
    const { handler, calls } = setup();
    const res = await handler(post('good', { action: 'explain', context }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      markdown: '**ok**',
      model: 'gemini-3.6-flash',
      fallback: false,
    });
    expect(calls[0].url).toContain('/models/gemini-3.6-flash:generateContent');
    expect(calls[0].init.headers['x-goog-api-key']).toBe('key');
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
  });

  it('"add" asks for JSON in a schema and returns a validated suggestion', async () => {
    const answer = {
      deck: 'Japanese::Vocabulary',
      cardType: 'ja-vocab',
      fields: { Japanese: 'かみます（かむ）', English: 'to chew' },
      afterSort: '000010',
      reason: 'r',
      duplicate: null,
    };
    const reply = (/** @type {object} */ a) => async () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(a) }] } }] }),
        { status: 200 },
      );
    const decks = [
      {
        name: 'Japanese::Vocabulary',
        description: 'd',
        cardTypes: ['ja-vocab'],
        lines: ['000010 | 3 | both | 2 | 食べます | to eat'],
      },
    ];
    const { handler, calls } = setup({
      fetchImpl: async (/** @type {any} */ url, /** @type {any} */ init) => {
        calls.push({ url, init });
        return reply(answer)();
      },
    });
    const res = await handler(post('good', { action: 'add', input: 'kamu', decks }));
    expect(res.status).toBe(200);
    expect((await res.json()).suggestions[0]).toMatchObject({
      deck: 'Japanese::Vocabulary',
      afterSort: '000010',
    });
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.generationConfig.responseMimeType).toBe('application/json');
    expect(sent.systemInstruction.parts[0].text).toContain('食べます | to eat');
    // a deck that was not offered is refused
    const bad = setup({ fetchImpl: reply({ ...answer, deck: 'Brand new deck' }) });
    expect((await bad.handler(post('good', { action: 'add', input: 'kamu', decks }))).status).toBe(
      502,
    );
    expect((await handler(post('good', { action: 'add', input: '', decks }))).status).toBe(400);
  });

  it('streams assistant answers: Gemini SSE in, text events out, thinking left out', async () => {
    const gemini = [
      { candidates: [{ content: { parts: [{ text: 'plan', thought: true }] } }] },
      { candidates: [{ content: { parts: [{ text: '**Hel' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'lo** world' }] } }] },
    ]
      .map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`)
      .join('');
    const { handler, calls } = setup({
      fetchImpl: async (/** @type {any} */ url, /** @type {any} */ init) => {
        calls.push({ url, init });
        return new Response(gemini, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const res = await handler(post('good', { action: 'explain', context, stream: true }));
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(calls[0].url).toContain(':streamGenerateContent?alt=sse');
    const events = (await res.text())
      .split('\n\n')
      .filter(Boolean)
      .map((e) => JSON.parse(e.replace(/^data: /, '')));
    expect(events).toEqual([
      { text: '**Hel' },
      { text: 'lo** world' },
      { done: true, model: 'gemini-3.6-flash', fallback: false },
    ]);
  });

  it('rejects missing or invalid tokens and uids outside ALLOWED_UIDS', async () => {
    const { handler, calls } = setup();
    expect((await handler(post(null, { action: 'explain', context }))).status).toBe(401);
    expect((await handler(post('forged', { action: 'explain', context }))).status).toBe(401);
    expect((await handler(post('stranger', { action: 'explain', context }))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('maps Gemini 429 to rate_limited', async () => {
    const { handler } = setup({ fetchImpl: async () => new Response('{}', { status: 429 }) });
    const res = await handler(post('good', { action: 'explain', context }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
  });

  it('retries once when Gemini is busy, then reports busy', async () => {
    let n = 0;
    const flaky = setup({
      busyRetryMs: 0,
      fetchImpl: async () =>
        n++ === 0
          ? new Response('{}', { status: 503 })
          : new Response(
              JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
            ),
    });
    expect((await flaky.handler(post('good', { action: 'explain', context }))).status).toBe(200);
    const down = setup({
      busyRetryMs: 0,
      fetchImpl: async () => new Response('{}', { status: 503 }),
    });
    const res = await down.handler(post('good', { action: 'explain', context }));
    expect(await res.json()).toEqual({ error: 'busy' });
  });

  it('rejects bad bodies and reports missing configuration', async () => {
    const { handler } = setup();
    expect((await handler(post('good', { action: 'nope', context }))).status).toBe(400);
    const unconfigured = createAiHandler({ env: { ...env, GEMINI_TEXT_API_KEY: '' } });
    const res = await unconfigured(post('good', { action: 'explain', context }));
    expect(await res.json()).toEqual({ error: 'not_configured' });
    expect((await handler(new Request('http://x/api/ai'))).status).toBe(405);
  });

  describe('model chain', () => {
    const models = { ...env, GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite' };
    const okBody = () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    /** @param {Record<string, number>} status  per model; 200 when missing */
    function chained(status) {
      /** @type {string[]} */
      const tried = [];
      const { handler } = setup({
        env: models,
        busyRetryMs: 0,
        fetchImpl: async (/** @type {string} */ url) => {
          const model = /models\/([^:]+):/.exec(url)?.[1] ?? '';
          tried.push(model);
          const s = status[model];
          return s ? new Response('{}', { status: s }) : okBody();
        },
      });
      return { handler, tried };
    }

    it('sends simple actions to lite and kanji and questions to the strong model', async () => {
      const { handler, tried } = chained({});
      await handler(post('good', { action: 'explain', context }));
      await handler(post('good', { action: 'kanji', context }));
      await handler(post('good', { action: 'ask', context, turns: [{ role: 'user', text: 'q' }] }));
      expect(tried).toEqual(['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.6-flash']);
      // fixing a leech needs the stronger model
      await handler(post('good', { action: 'improve', context }));
      expect(tried.at(-1)).toBe('gemini-3.6-flash');
    });

    it('falls back to the other model when one is over its quota', async () => {
      const { handler, tried } = chained({ 'gemini-3.6-flash': 429 });
      const res = await handler(post('good', { action: 'kanji', context }));
      expect(await res.json()).toEqual({
        markdown: 'ok',
        model: 'gemini-3.5-flash-lite',
        fallback: true,
      });
      expect(tried).toEqual(['gemini-3.6-flash', 'gemini-3.5-flash-lite']);
    });

    it('falls back when a model stays busy after one retry', async () => {
      const { handler, tried } = chained({ 'gemini-3.5-flash-lite': 503 });
      const res = await handler(post('good', { action: 'examples', context }));
      expect((await res.json()).model).toBe('gemini-3.6-flash');
      expect(tried).toEqual(['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash']);
    });

    it('reports rate_limited only when every model is over its quota', async () => {
      const { handler } = chained({ 'gemini-3.6-flash': 429, 'gemini-3.5-flash-lite': 429 });
      const res = await handler(post('good', { action: 'kanji', context }));
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ error: 'rate_limited' });
    });

    it('follows a manual choice; lite never spends the strong quota', async () => {
      const strong = chained({});
      await strong.handler(post('good', { action: 'explain', context, modelChoice: 'strong' }));
      expect(strong.tried).toEqual(['gemini-3.6-flash']);
      const lite = chained({ 'gemini-3.5-flash-lite': 429 });
      const res = await lite.handler(
        post('good', { action: 'kanji', context, modelChoice: 'lite' }),
      );
      expect(res.status).toBe(429);
      expect(lite.tried).toEqual(['gemini-3.5-flash-lite']);
    });

    it('rejects an unknown model choice', async () => {
      const { handler } = chained({});
      const res = await handler(post('good', { action: 'explain', context, modelChoice: 'pro' }));
      expect(res.status).toBe(400);
    });

    it('tries every listed model before giving up', async () => {
      /** @type {string[]} */
      const tried = [];
      const { handler } = setup({
        env: { ...env, GEMINI_MODEL: 'a, b', GEMINI_FALLBACK_MODEL: 'c' },
        fetchImpl: async (/** @type {string} */ url) => {
          const model = /models\/([^:]+):/.exec(url)?.[1] ?? '';
          tried.push(model);
          return model === 'c' ? okBody() : new Response('{}', { status: 429 });
        },
      });
      const res = await handler(post('good', { action: 'kanji', context }));
      expect(await res.json()).toEqual({ markdown: 'ok', model: 'c', fallback: true });
      expect(tried).toEqual(['a', 'b', 'c']);
    });

    it('moves on from a model that does not start answering, and skips it for a while', async () => {
      /** @type {string[]} */
      const tried = [];
      let t = 0;
      const { handler } = setup({
        env: { ...env, GEMINI_MODEL: 'hangs, works' },
        startMs: 20,
        now: () => t,
        fetchImpl: (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
          const model = /models\/([^:]+):/.exec(url)?.[1] ?? '';
          tried.push(model);
          if (model === 'works') return Promise.resolve(okBody());
          // like the free tier: no answer, only the abort ends it
          return new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
          );
        },
      });
      const res = await handler(post('good', { action: 'kanji', context }));
      expect(await res.json()).toEqual({ markdown: 'ok', model: 'works', fallback: true });
      expect(tried).toEqual(['hangs', 'works']);

      // skipped at once next time
      await handler(post('good', { action: 'kanji', context }));
      expect(tried).toEqual(['hangs', 'works', 'works']);
      // and tried again later
      t += 16 * 60_000;
      await handler(post('good', { action: 'kanji', context }));
      expect(tried.slice(3)).toEqual(['hangs', 'works']);
    });

    it('gives the last model of the chain the whole time', async () => {
      const { handler } = setup({
        startMs: 5,
        fetchImpl: () => new Promise((r) => setTimeout(() => r(okBody()), 30)),
      });
      const res = await handler(post('good', { action: 'kanji', context }));
      expect(res.status).toBe(200);
    });

    it('uses the one model for everything when no fallback is configured', async () => {
      const { handler, calls } = setup();
      await handler(post('good', { action: 'explain', context, modelChoice: 'lite' }));
      expect(calls[0].url).toContain('/models/gemini-3.6-flash:');
    });
  });
});
