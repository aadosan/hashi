/**
 * Pronunciation check engine: the speech model per study language in a worker
 * (workers/pron.worker.js), downloaded once per device into Cache Storage.
 * Polish checks the mistakes typical of a Japanese speaker (core/pron/pl.js),
 * Japanese checks vowel length and っ (core/pron/ja.js) and the pitch accent
 * against the Azure recording (core/pron/pitch.js).
 *
 * The model downloads by itself in the background when a deck in that language
 * is opened (preload),
 * without starting it, so an iPhone does not hold it in memory until a word is
 * checked.
 */

/** @typedef {'pl' | 'ja'} PronLanguage */

const CACHE = 'hashi-pron-v1';
const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

/** Models (Apache-2.0) by language. */
export const PRON_MODELS = {
  // wav2vec2 XLS-R large pl (jonatasgrosman), int8, 355 MB
  pl: 'https://huggingface.co/XDcobra/wav2vec2-large-xlsr-53-polish-ONNX/resolve/main/',
  // vumichien/wav2vec2-large-xlsr-japanese-hiragana, ONNX, 317 MB: writes hiragana with ー and っ
  ja: 'https://huggingface.co/juujika/wav2vec2-japanese-hiragana-onnx/resolve/main/',
};

/** @param {PronLanguage} lang */
function cfgFor(lang) {
  const base = PRON_MODELS[lang];
  return {
    key: lang,
    modelUrl: `${base}onnx/${lang === 'pl' ? 'model_int8.onnx' : 'model.onnx'}`,
    vocabUrl: `${base}vocab.json`,
    ortBase: ORT_BASE,
    // pitch accent dictionary (Kanjium, CC BY-SA 4.0), Japanese only
    accentsUrl:
      lang === 'ja' && typeof location !== 'undefined'
        ? new URL('/data/accents-v1.tsv', location.href).href
        : undefined,
  };
}

/** A check takes a few seconds on an iPhone; after this the worker is taken for dead. */
const JUDGE_MS = 45_000;

export function createPronService() {
  /** @type {Worker | null} */
  let worker = null;
  /** @type {PronLanguage | null} */
  let workerLang = null;
  /** @type {Promise<void> | null} */
  let ready = null;
  let seq = 0;
  /** @type {Map<number, {res: (r: any) => void, rej: (e: Error) => void}>} */
  const waiting = new Map();
  /** Background downloads by language, with progress. @type {Map<PronLanguage, {p: Promise<void>, got: number, total: number}>} */
  const downloads = new Map();

  /**
   * Streams one file into Cache Storage; the second branch only counts bytes.
   * @param {string} url
   * @param {{got: number, total: number} | null} track
   */
  async function fetchToCache(url, track) {
    const cache = await caches.open(CACHE);
    if (await cache.match(url)) return;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download: HTTP ${res.status}`);
    if (!track || !res.body?.tee) {
      await cache.put(url, res);
      return;
    }
    track.total = Number(res.headers.get('content-length')) || 0;
    const [a, b] = res.body.tee();
    const saving = cache.put(url, new Response(a, { headers: res.headers }));
    saving.catch(() => {});
    const reader = b.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        track.got += value.length;
      }
    } finally {
      await saving;
    }
  }

  /** @param {PronLanguage} lang */
  function preload(lang) {
    if (downloads.has(lang) || typeof caches === 'undefined') return downloads.get(lang)?.p;
    const cfg = cfgFor(lang);
    const d = { p: Promise.resolve(), got: 0, total: 0 };
    d.p = (async () => {
      await fetchToCache(cfg.vocabUrl, null);
      await fetchToCache(cfg.modelUrl, d);
    })().catch((e) => {
      console.warn('[pron] background download failed', e?.message);
      downloads.delete(lang);
    });
    downloads.set(lang, d);
    return d.p;
  }

  /** @param {string} msg */
  function dropWorker(msg) {
    waiting.forEach((w) => w.rej(new Error(msg)));
    waiting.clear();
    ready = null;
    try {
      worker?.terminate();
    } catch {
      // already gone
    }
    worker = null;
    workerLang = null;
  }

  /**
   * Starts the model of a language (waits for its background download).
   * @param {PronLanguage} lang
   * @param {(s: {stage: 'download', percent: number | null} | {stage: 'starting'}) => void} onStatus
   */
  function engine(lang, onStatus) {
    if (ready && workerLang === lang) return ready;
    if (worker && workerLang !== lang) dropWorker('language');
    workerLang = lang;
    ready = (async () => {
      const d = downloads.get(lang);
      if (d) {
        const tick = setInterval(
          () =>
            onStatus({
              stage: 'download',
              percent: d.total ? Math.round((100 * d.got) / d.total) : null,
            }),
          500,
        );
        try {
          await d.p;
        } finally {
          clearInterval(tick);
        }
      }
      const w = new Worker(new URL('../workers/pron.worker.js', import.meta.url), {
        type: 'module',
      });
      worker = w;
      await new Promise((res, rej) => {
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'progress')
            onStatus(
              m.init
                ? { stage: 'starting' }
                : {
                    stage: 'download',
                    percent: m.total ? Math.round((100 * m.got) / m.total) : null,
                  },
            );
          else if (m.type === 'ready') res(undefined);
          else if (m.type === 'error' && m.id == null) rej(new Error(m.message));
          else if (m.type === 'result' || m.type === 'error') {
            const p = waiting.get(m.id);
            waiting.delete(m.id);
            if (p) m.type === 'result' ? p.res(m.r) : p.rej(new Error(m.message));
          }
        };
        // the worker can still die after loading (memory on an iPhone): pending
        // checks fail and the next tap loads the model again
        w.onerror = (e) => {
          const msg = e.message || 'worker';
          rej(new Error(msg));
          dropWorker(msg);
        };
        w.onmessageerror = () => dropWorker('worker message');
        w.postMessage({ type: 'load', cfg: cfgFor(lang) });
        onStatus({ stage: 'starting' });
      });
    })();
    ready.catch(() => dropWorker('load failed'));
    return ready;
  }

  /**
   * @param {{lang: PronLanguage, audio: Float32Array, text: string, thr: number,
   *   ref?: Float32Array | null, refKey?: string, word?: string}} m  audio: 16 kHz mono, transferred
   * @returns {Promise<any>}
   */
  function judge(m) {
    const id = ++seq;
    return new Promise((res, rej) => {
      if (!worker || workerLang !== m.lang) {
        rej(new Error('worker'));
        return;
      }
      const timer = setTimeout(() => dropWorker('timeout'), JUDGE_MS);
      waiting.set(id, {
        res: (r) => {
          clearTimeout(timer);
          res(r);
        },
        rej: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      const transfer = [m.audio.buffer];
      if (m.ref) transfer.push(m.ref.buffer);
      worker.postMessage({ type: 'judge', id, ...m }, transfer);
    });
  }

  /**
   * Downloads and then starts the model in the background (a deck in that
   * language is open), so the first check does not wait for it.
   * @param {PronLanguage} lang
   */
  function warm(lang) {
    Promise.resolve(preload(lang))
      .then(() => (downloads.has(lang) ? engine(lang, () => {}) : undefined))
      .catch((e) => console.warn('[pron] warm-up', e?.message));
  }

  /**
   * The model voice's recording analysed ahead of a check, when the model is running.
   * @param {{lang: PronLanguage, text: string, refKey: string, ref: Float32Array}} m
   */
  function prepareRef(m) {
    if (!worker || workerLang !== m.lang || !ready) return;
    const w = worker;
    ready
      .then(() => w === worker && w.postMessage({ type: 'ref', ...m }, [m.ref.buffer]))
      .catch(() => {});
  }

  /** Whether the model of a language is on this device already. @param {PronLanguage} lang */
  async function cached(lang) {
    try {
      return Boolean(await (await caches.open(CACHE)).match(cfgFor(lang).modelUrl));
    } catch {
      return false;
    }
  }

  /** Frees the space of the downloaded models (Settings). */
  async function removeModels() {
    dropWorker('removed');
    downloads.clear();
    try {
      return await caches.delete(CACHE);
    } catch {
      return false;
    }
  }

  return { preload, warm, engine, judge, prepareRef, cached, removeModels };
}

/** @typedef {ReturnType<typeof createPronService>} PronService */
