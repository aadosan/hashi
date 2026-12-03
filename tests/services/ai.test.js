import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createAiService, AiError } from '../../src/services/ai.js';

let n = 0;
/** @type {import('../../src/core/ai/context.js').AiContext} */
const context = {
  deck: 'D',
  kind: 'Basic',
  language: 'EN',
  fields: [{ name: 'Front', value: 'hi' }],
};

/** @param {(req: any) => Response} respond @param {object} [over] */
async function setup(respond, over = {}) {
  const storage = await createIdbStorage(`ai-${n++}`);
  /** @type {any[]} */
  const requests = [];
  const ai = createAiService({
    storage,
    getIdToken: async () => 'tok',
    isOnline: () => true,
    fetchImpl: async (_url, init) => {
      const req = { ...init, body: JSON.parse(String(init?.body)) };
      requests.push(req);
      return respond(req);
    },
    ...over,
  });
  return { ai, storage, requests };
}

const ok = () => new Response(JSON.stringify({ markdown: 'answer', model: 'm' }));

describe('AI service', () => {
  it('caches preset answers per note and bypasses the cache on Regenerate', async () => {
    const { ai, storage, requests } = await setup(ok);
    expect(await ai.preset('explain', context, { noteId: 7 })).toEqual({
      markdown: 'answer',
      cached: false,
      model: 'm',
      fallback: undefined,
    });
    expect(await ai.preset('explain', context, { noteId: 7 })).toEqual({
      markdown: 'answer',
      cached: true,
      model: 'm',
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.authorization).toBe('Bearer tok');
    await ai.preset('explain', context, { noteId: 7, regenerate: true });
    expect(requests).toHaveLength(2);
    const [entry] = await storage.list('aiCache');
    expect(entry).toMatchObject({ noteId: 7, action: 'explain', language: 'EN' });
    // another language is another key
    await ai.preset('explain', { ...context, language: 'PL' }, { noteId: 7 });
    expect(requests).toHaveLength(3);
  });

  it('does not cache unsaved notes or free questions', async () => {
    const { ai, storage } = await setup(ok);
    await ai.preset('examples', context, { noteId: null });
    expect((await ai.ask(context, [{ role: 'user', text: 'q' }])).markdown).toBe('answer');
    expect(await storage.list('aiCache')).toEqual([]);
  });

  it('reports offline, rate limits and auth problems as typed errors', async () => {
    const offline = await setup(ok, { isOnline: () => false });
    await expect(offline.ai.preset('explain', context)).rejects.toMatchObject({ code: 'offline' });
    const down = await setup(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(down.ai.preset('explain', context)).rejects.toMatchObject({ code: 'offline' });
    const limited = await setup(
      () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 }),
    );
    await expect(limited.ai.preset('explain', context)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    const denied = await setup(() => new Response('{"error":"forbidden"}', { status: 403 }));
    await expect(denied.ai.ask(context, [{ role: 'user', text: 'q' }])).rejects.toBeInstanceOf(
      AiError,
    );
    const local = await setup(ok, { getIdToken: null });
    expect(local.ai.available).toBe(false);
  });

  it('streams an answer: text grows, the full answer is cached', async () => {
    const sse = (/** @type {object[]} */ events) =>
      new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    const { ai, storage, requests } = await setup(() =>
      sse([{ text: 'Hel' }, { text: 'lo' }, { done: true, model: 'm', fallback: false }]),
    );
    /** @type {string[]} */
    const seen = [];
    const res = await ai.preset('explain', context, { noteId: 3, onText: (t) => seen.push(t) });
    expect(requests[0].body.stream).toBe(true);
    expect(seen).toEqual(['Hel', 'Hello']);
    expect(res).toMatchObject({ markdown: 'Hello', cached: false, model: 'm' });
    expect((await storage.list('aiCache')).map((d) => /** @type {any} */ (d).markdown)).toEqual([
      'Hello',
    ]);

    // a stream that breaks off is an error, nothing cached
    const broken = await setup(() => sse([{ text: 'Hal' }, { error: 'upstream' }]));
    await expect(
      broken.ai.preset('explain', context, { noteId: 4, onText: () => {} }),
    ).rejects.toBeInstanceOf(AiError);
    expect(await broken.storage.list('aiCache')).toEqual([]);

    // a server that answers with plain JSON still works
    const plain = await setup(ok);
    expect(
      (await plain.ai.ask(context, [{ role: 'user', text: 'q' }], { onText: () => {} })).markdown,
    ).toBe('answer');
  });

  it('sends the model choice from the settings', async () => {
    const { ai, requests } = await setup(ok, { getModelChoice: async () => 'lite' });
    await ai.preset('kanji', context, { noteId: null });
    expect(requests[0].body.modelChoice).toBe('lite');
  });
});
