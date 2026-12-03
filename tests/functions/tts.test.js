import { describe, expect, it } from 'vitest';
import { createTtsHandler } from '../../netlify/functions/tts.mjs';

const env = {
  FIREBASE_PROJECT_ID: 'proj',
  AZURE_SPEECH_KEY: 'key',
  AZURE_SPEECH_REGION: 'eastus',
  ALLOWED_UIDS: 'me',
};

/** Azure answer: an MP3 of `size` bytes. */
const audio = (size = 3000) =>
  new Response(new Uint8Array(size), { status: 200, headers: { 'content-type': 'audio/mpeg' } });

/** @param {(() => Response)} reply */
function setup(reply = () => audio()) {
  /** @type {any[]} */
  const calls = [];
  const handler = createTtsHandler({
    env,
    busyRetryMs: 0,
    verifyToken: async (token) => {
      if (token === 'good') return 'me';
      if (token === 'stranger') return 'someone';
      throw new Error('bad token');
    },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return reply();
    },
  });
  return { handler, calls };
}

/** @param {string | null} token @param {any} body */
const post = (token, body) =>
  new Request('http://x/api/tts', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify(body),
  });

describe('/api/tts', () => {
  it('returns MP3 audio for an allowed user; the key stays on the server', async () => {
    const { handler, calls } = setup();
    const res = await handler(post('good', { text: '生', reading: 'なま' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('x-tts-voice')).toBe('ja-JP-NanamiNeural');
    expect(new Uint8Array(await res.arrayBuffer()).length).toBe(3000);
    expect(calls[0].url).toBe('https://eastus.tts.speech.microsoft.com/cognitiveservices/v1');
    expect(calls[0].init.headers['ocp-apim-subscription-key']).toBe('key');
    expect(calls[0].init.headers['x-microsoft-outputformat']).toMatch(/mp3$/);
    expect(calls[0].init.body).toContain('<sub alias="なま">生</sub>');
  });

  it('speaks in the voice from the settings', async () => {
    const { handler, calls } = setup();
    const res = await handler(post('good', { text: '橋', voice: 'ja-JP-KeitaNeural' }));
    expect(res.headers.get('x-tts-voice')).toBe('ja-JP-KeitaNeural');
    expect(calls[0].init.body).toContain('<voice name="ja-JP-KeitaNeural">');
  });

  it('rejects missing, invalid and foreign tokens before calling Azure', async () => {
    const { handler, calls } = setup();
    expect((await handler(post(null, { text: '生' }))).status).toBe(401);
    expect((await handler(post('bad', { text: '生' }))).status).toBe(401);
    expect((await handler(post('stranger', { text: '生' }))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('rejects text that is not Japanese or too long', async () => {
    const { handler, calls } = setup();
    expect((await handler(post('good', { text: 'hello' }))).status).toBe(400);
    expect((await handler(post('good', { text: '猫'.repeat(1001) }))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('retries once on 429, then reports the quota', async () => {
    let n = 0;
    const once = setup(() => (n++ === 0 ? new Response('', { status: 429 }) : audio()));
    expect((await once.handler(post('good', { text: '橋' }))).status).toBe(200);
    expect(once.calls).toHaveLength(2);

    const always = setup(() => new Response('', { status: 429 }));
    const res = await always.handler(post('good', { text: '橋' }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
  });

  it('reports a key Azure refuses apart from missing variables', async () => {
    for (const status of [401, 403]) {
      const { handler } = setup(() => new Response('', { status }));
      const res = await handler(post('good', { text: '橋' }));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'key_refused' });
    }
  });

  it('is not configured without the server variables', async () => {
    for (const missing of ['AZURE_SPEECH_KEY', 'AZURE_SPEECH_REGION']) {
      const handler = createTtsHandler({ env: { ...env, [missing]: '' } });
      expect((await handler(post('good', { text: '橋' }))).status).toBe(500);
    }
    // the region goes into the host name
    const handler = createTtsHandler({ env: { ...env, AZURE_SPEECH_REGION: 'evil.com/x' } });
    expect((await handler(post('good', { text: '橋' }))).status).toBe(500);
  });
});
