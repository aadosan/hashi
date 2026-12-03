import { describe, expect, it } from 'vitest';
import { createTtsService } from '../../src/services/tts.js';
import { AiError } from '../../src/services/ai.js';
import { voicesByLanguage } from '../../src/core/lang/languages.js';

/** In-memory media store with fake object URLs. */
function memoryMedia() {
  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  return {
    files,
    async putMany(/** @type {{name: string, data: Uint8Array}[]} */ items) {
      for (const it of items) files.set(it.name, it.data);
    },
    async urlFor(/** @type {string} */ name) {
      return files.has(name) ? `blob:${name}:${files.get(name)?.length}` : null;
    },
    async read() {
      return null;
    },
    async count() {
      return files.size;
    },
    async clear() {},
    close() {},
  };
}

function memoryAudioDoc() {
  /** @type {Map<string, Uint8Array>} */
  const docs = new Map();
  return {
    docs,
    async get(/** @type {string} */ id) {
      return docs.get(id) ?? null;
    },
    async put(/** @type {string} */ id, /** @type {Uint8Array} */ audio) {
      docs.set(id, audio);
      return true;
    },
    async removeGemini() {
      return 2;
    },
  };
}

/** @param {{status?: number, body?: any, size?: number}} [o] */
function server(o = {}) {
  /** @type {any[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (o.status && o.status !== 200)
      return new Response(JSON.stringify(o.body ?? {}), { status: o.status });
    return new Response(new Uint8Array(o.size ?? 100), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg', 'x-tts-voice': 'v' },
    });
  };
  return { calls, fetchImpl };
}

const item = { text: '橋', reading: 'はし' };

describe('tts service', () => {
  it('makes the audio once, then plays it from this device', async () => {
    const media = memoryMedia();
    const audioDoc = memoryAudioDoc();
    const { calls, fetchImpl } = server();
    const tts = createTtsService({
      media,
      audioDoc,
      getIdToken: async () => 'tok',
      fetchImpl,
      isOnline: () => true,
    });
    expect(await tts.local(item, 'f')).toBeNull();
    const first = await tts.load(item, 'f');
    expect(first.made).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].init.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(calls[0].init.body)).toEqual({ ...item, voice: 'ja-JP-NanamiNeural' });
    await Promise.resolve();
    expect(audioDoc.docs.size).toBe(1);
    const again = await tts.load(item, 'f');
    expect(again).toEqual({ url: first.url, made: false });
    expect(calls).toHaveLength(1);
  });

  it('takes audio made on another device from Firestore', async () => {
    const audioDoc = memoryAudioDoc();
    const a = createTtsService({
      media: memoryMedia(),
      audioDoc,
      getIdToken: async () => 'tok',
      fetchImpl: server().fetchImpl,
      isOnline: () => true,
    });
    await a.load(item, 'f');
    const other = server();
    const b = createTtsService({
      media: memoryMedia(),
      audioDoc,
      getIdToken: async () => 'tok',
      fetchImpl: other.fetchImpl,
      isOnline: () => true,
    });
    expect((await b.load(item, 'f')).made).toBe(false);
    expect(other.calls).toHaveLength(0);
  });

  it('finds stored audio without making any', async () => {
    const audioDoc = memoryAudioDoc();
    const { calls, fetchImpl } = server();
    const make = () =>
      createTtsService({
        media: memoryMedia(),
        audioDoc,
        getIdToken: async () => 'tok',
        fetchImpl,
        isOnline: () => true,
      });
    const tts = make();
    expect(await tts.stored(item, 'f')).toBeNull();
    expect(calls).toHaveLength(0);
    await tts.load(item, 'f');
    // another device: from Firestore, still no request to Azure
    expect(await make().stored(item, 'f')).toMatch(/^blob:/);
    expect(calls).toHaveLength(1);
  });

  it('makes it again on request', async () => {
    const media = memoryMedia();
    const { calls, fetchImpl } = server();
    const tts = createTtsService({
      media,
      audioDoc: memoryAudioDoc(),
      getIdToken: async () => 'tok',
      fetchImpl,
      isOnline: () => true,
    });
    await tts.load(item, 'f');
    expect((await tts.load(item, 'f', { regenerate: true })).made).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('maps failures to assistant error codes', async () => {
    const make = (/** @type {any} */ o, online = true) =>
      createTtsService({
        media: memoryMedia(),
        audioDoc: null,
        getIdToken: async () => 'tok',
        fetchImpl: server(o).fetchImpl,
        isOnline: () => online,
      });
    await expect(make({}, false).load(item, 'f')).rejects.toMatchObject({ code: 'offline' });
    await expect(
      make({ status: 429, body: { error: 'rate_limited' } }).load(item, 'f'),
    ).rejects.toMatchObject({
      code: 'rate_limited',
    });
    await expect(make({ status: 403 }).load(item, 'f')).rejects.toMatchObject({ code: 'auth' });
    await expect(
      make({ status: 502, body: { error: 'key_refused' } }).load(item, 'f'),
    ).rejects.toMatchObject({ code: 'key_refused' });
    await expect(
      make({ status: 502, body: { error: 'upstream' } }).load(item, 'f'),
    ).rejects.toBeInstanceOf(AiError);
  });

  it('keeps a recording per button, each in its own voice', async () => {
    const media = memoryMedia();
    const { calls, fetchImpl } = server();
    const tts = createTtsService({
      media,
      audioDoc: memoryAudioDoc(),
      getIdToken: async () => 'tok',
      fetchImpl,
      isOnline: () => true,
      getVoices: async () => voicesByLanguage({ f: 'ja-JP-AoiNeural', m: 'ja-JP-DaichiNeural' }),
    });
    const f = await tts.load(item, 'f');
    const m = await tts.load(item, 'm');
    expect(f.url).not.toBe(m.url);
    expect(calls.map((c) => JSON.parse(c.init.body).voice)).toEqual([
      'ja-JP-AoiNeural',
      'ja-JP-DaichiNeural',
    ]);
    expect([...media.files.keys()].every((n) => /^tts-[0-9a-f]{64}\.mp3$/.test(n))).toBe(true);
  });

  it('reads an assistant answer without storing it, once per session', async () => {
    const media = memoryMedia();
    const audioDoc = memoryAudioDoc();
    const { calls, fetchImpl } = server();
    const tts = createTtsService({
      media,
      audioDoc,
      getIdToken: async () => 'tok',
      fetchImpl,
      isOnline: () => true,
    });
    const url = await tts.speak({ text: '毎日勉強します。', reading: '' });
    expect(await tts.speak({ text: '毎日勉強します。', reading: '' })).toBe(url);
    expect(calls).toHaveLength(1);
    expect(media.files.size).toBe(0);
    expect(audioDoc.docs.size).toBe(0);
  });

  it('removes the Gemini recordings only online', async () => {
    const make = (/** @type {boolean} */ online) =>
      createTtsService({
        media: memoryMedia(),
        audioDoc: memoryAudioDoc(),
        getIdToken: async () => 'tok',
        isOnline: () => online,
      });
    expect(await make(true).removeGeminiRecordings()).toBe(2);
    expect(await make(false).removeGeminiRecordings()).toBe(0);
  });

  it('is unavailable without an account', () => {
    const tts = createTtsService({ media: memoryMedia(), audioDoc: null, getIdToken: null });
    expect(tts.available).toBe(false);
  });
});
