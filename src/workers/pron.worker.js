/**
 * Pronunciation check off the main thread (services/pron.js). Runs one
 * wav2vec2 model at a time (Polish or Japanese, ~320-355 MB int8 ONNX from
 * Hugging Face, kept in Cache Storage) with ONNX Runtime Web from the CDN.
 * The app has no COOP/COEP, so WebAssembly runs on one thread; silence is cut
 * before the model.
 *
 * Messages in:  {type: 'load', cfg}                      -> {type: 'progress', got, total, init?} ... {type: 'ready'}
 *               {type: 'judge', id, lang, audio, text, thr, ref?, refKey?} -> {type: 'result', id, r}
 * Errors:       {type: 'error', id?, message}
 */
import { blankOf, forcedAlign, logSoftmax, normalizeAudio, trimSilence } from '../core/pron/ctc.js';
import { judgePl } from '../core/pron/pl.js';
import { judgeJa } from '../core/pron/ja.js';
import { comparePitch, moraSpans, pitchTrack, yin } from '../core/pron/pitch.js';
import { compareToAccent, lookupAccent, parseAccents } from '../core/pron/accent.js';

const SR = 16000;
const CACHE = 'hashi-pron-v1';

/** @type {any} */
let ort = null;
/** @type {any} */
let session = null;
/** @type {string | null} */
let loadedKey = null;
/** @type {Record<string, number>} */
let vocab = {};
let blank = 0;
/** Pitch accent dictionary (Japanese), loaded with the first check. @type {Promise<import('../core/pron/accent.js').AccentIndex | null> | null} */
let accents = null;
/** @type {string | null} */
let accentsUrl = null;
/** Reference pitch tracks by refKey (the same card checked again). @type {Map<string, any>} */
const refTracks = new Map();

/** The stage in an error message, so a phone screenshot says what failed. */
const stage = (/** @type {string} */ name, /** @type {Promise<any>} */ p) =>
  p.catch((e) => {
    throw new Error(`${name}: ${e?.message ?? e}`);
  });

/**
 * Without Blob: Safari on iPhone could not read 355 MB back from a Blob
 * (tested on an iPhone). The response is split with clone(): one copy streams
 * into Cache Storage, the other into one buffer.
 * @param {string} url
 * @param {(got: number, total: number) => void} [onProgress]
 */
async function cachedFetch(url, onProgress) {
  /** @type {Cache | null} */
  let cache = null;
  try {
    cache = await caches.open(CACHE);
  } catch {
    // no Cache Storage: from the network every time
  }
  const hit = cache && (await cache.match(url).catch(() => undefined));
  if (hit) {
    try {
      return await hit.arrayBuffer();
    } catch {
      await cache?.delete(url).catch(() => {});
    }
  }
  const res = await stage('download', fetch(url));
  if (!res.ok || !res.body) throw new Error(`download: HTTP ${res.status}`);
  const saving = cache ? cache.put(url, res.clone()).catch(() => {}) : null;
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  let buf = total ? new Uint8Array(total) : null;
  /** @type {Uint8Array[] | null} */
  let chunks = total ? null : [];
  let got = 0;
  let last = 0;
  for (;;) {
    const { done, value } = await stage('download', reader.read());
    if (done) break;
    if (buf && got + value.length > buf.length) {
      chunks = [buf.subarray(0, got)];
      buf = null;
    }
    if (buf) buf.set(value, got);
    else chunks?.push(value);
    got += value.length;
    if (onProgress && got - last > 2e6) {
      last = got;
      onProgress(got, total);
    }
  }
  if (!buf) {
    buf = new Uint8Array(got);
    let o = 0;
    for (const c of chunks ?? []) {
      buf.set(c, o);
      o += c.length;
    }
  }
  if (saving) await saving;
  return got === buf.length ? buf.buffer : buf.slice(0, got).buffer;
}

/** The accent dictionary, or null when it cannot be loaded (the model voice is the reference then). */
function accentIndex() {
  if (!accents && accentsUrl)
    accents = cachedFetch(accentsUrl)
      .then((b) => parseAccents(new TextDecoder().decode(b)))
      .catch((e) => {
        console.warn('[pron] accents', e);
        accents = null;
        return null;
      });
  return accents ?? Promise.resolve(null);
}

/** @param {{key: string, modelUrl: string, vocabUrl: string, ortBase: string, accentsUrl?: string}} cfg */
async function load(cfg) {
  if (cfg.accentsUrl) accentsUrl = cfg.accentsUrl;
  if (session && loadedKey === cfg.key) return;
  if (!ort) {
    try {
      ort = await import(/* @vite-ignore */ `${cfg.ortBase}ort.wasm.min.mjs`);
    } catch (e) {
      throw new Error(`onnxruntime: ${/** @type {any} */ (e)?.message ?? e}`, { cause: e });
    }
    ort.env.wasm.wasmPaths = cfg.ortBase;
    ort.env.wasm.numThreads = 1;
  }
  // one model in memory at a time (iPhone)
  if (session) {
    await session.release?.().catch(() => {});
    session = null;
    loadedKey = null;
    refTracks.clear();
  }
  vocab = JSON.parse(new TextDecoder().decode(await cachedFetch(cfg.vocabUrl)));
  blank = blankOf(vocab);
  const bytes = await cachedFetch(cfg.modelUrl, (got, total) =>
    postMessage({ type: 'progress', got, total }),
  );
  postMessage({ type: 'progress', got: bytes.byteLength, total: bytes.byteLength, init: true });
  session = await stage(
    'model',
    ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] }),
  );
  loadedKey = cfg.key;
}

/** @param {Float32Array} audio */
async function logprobs(audio) {
  const inp = normalizeAudio(audio);
  const out = await session.run({
    input_values: new ort.Tensor('float32', inp, [1, inp.length]),
  });
  const lg = out.logits;
  const [, T, V] = lg.dims;
  return logSoftmax(lg.data, T, V);
}

/** @param {Float32Array} audio @param {Float64Array[]} lp @param {string} kana */
function track(audio, lp, kana) {
  const spans = forcedAlign(lp, kana, vocab, blank);
  return spans ? pitchTrack(yin(audio, SR), moraSpans(spans, kana), kana) : null;
}

/**
 * @param {{lang: 'pl' | 'ja', audio: Float32Array, text: string, thr: number,
 *   ref?: Float32Array | null, refKey?: string, word?: string}} m  word: the card's text (accent lookup)
 */
async function judge(m) {
  const t0 = performance.now();
  const lp = await logprobs(m.audio);
  if (m.lang === 'pl') {
    return { ...judgePl(lp, m.text, vocab, blank, m.thr), ms: Math.round(performance.now() - t0) };
  }
  const r = judgeJa(lp, m.text, vocab, blank, m.thr);
  /** @type {any} */
  let pitch = null;
  if (!r.unclear) {
    const user = track(m.audio, lp, m.text);
    let ref = m.refKey ? refTracks.get(m.refKey) : undefined;
    if (ref === undefined && m.ref) {
      const x = trimSilence(m.ref, SR);
      ref = track(x, await logprobs(x), m.text);
      if (m.refKey) refTracks.set(m.refKey, ref);
    }
    const known = user && m.word !== undefined ? await accentIndex() : null;
    const acc = known ? lookupAccent(known, m.word ?? '', m.text) : null;
    if (user) {
      // the dictionary's accent when it knows the word, else the model voice
      const dict = acc ? compareToAccent(user.levels, acc, m.text) : null;
      pitch = {
        user,
        ref: ref ?? null,
        compare: dict ?? (ref ? comparePitch(ref.levels, user.levels) : null),
        accent: dict ? { n: dict.accent, type: dict.type, pattern: dict.pattern } : null,
      };
    }
  }
  return { ...r, pitch, ms: Math.round(performance.now() - t0) };
}

/** Messages run one after another: one ONNX session, one thread. */
let queue = Promise.resolve();
self.onmessage = (e) => {
  queue = queue.then(() => handle(e.data));
};

/** @param {any} m */
async function handle(m) {
  try {
    if (m.type === 'load') {
      await load(m.cfg);
      postMessage({ type: 'ready' });
    } else if (m.type === 'judge') {
      postMessage({ type: 'result', id: m.id, r: await judge(m) });
    } else if (m.type === 'ref') {
      // the model voice analysed ahead of the check (answer shown); errors only logged
      if (!refTracks.has(m.refKey)) {
        const x = trimSilence(m.ref, SR);
        refTracks.set(m.refKey, track(x, await logprobs(x), m.text));
      }
    }
  } catch (err) {
    if (m.type === 'ref') {
      console.warn('[pron] reference', err);
      return;
    }
    postMessage({
      type: 'error',
      id: m.id,
      message: String(/** @type {any} */ (err)?.message ?? err),
    });
  }
}
