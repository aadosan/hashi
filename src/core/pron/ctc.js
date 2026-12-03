/**
 * CTC helpers for the pronunciation check (wav2vec2 models, character CTC).
 * From an earlier prototype where the Polish check was tuned on real
 * recordings; the Japanese check (core/pron/ja.js) reuses them.
 * Pure: no DOM, no storage.
 *
 * `lp` is the model output as log-probabilities: one Float64Array of V values
 * per frame (20 ms each for wav2vec2 at 16 kHz).
 */

/** log(exp(x) + exp(y)) without overflow. @param {number} x @param {number} y */
export const logAddExp = (x, y) =>
  x === -Infinity
    ? y
    : y === -Infinity
      ? x
      : Math.max(x, y) + Math.log1p(Math.exp(-Math.abs(x - y)));

/**
 * Logits [T*V] to log-softmax rows.
 * @param {ArrayLike<number>} data
 * @param {number} T
 * @param {number} V
 * @returns {Float64Array[]}
 */
export function logSoftmax(data, T, V) {
  const rows = [];
  for (let t = 0; t < T; t++) {
    let mx = -Infinity;
    for (let v = 0; v < V; v++) mx = Math.max(mx, data[t * V + v]);
    let z = 0;
    for (let v = 0; v < V; v++) z += Math.exp(data[t * V + v] - mx);
    const row = new Float64Array(V);
    const lz = mx + Math.log(z);
    for (let v = 0; v < V; v++) row[v] = data[t * V + v] - lz;
    rows.push(row);
  }
  return rows;
}

/** The blank token of a wav2vec2 vocabulary. @param {Record<string, number>} vocab */
export const blankOf = (vocab) => vocab['<pad>'] ?? vocab['[PAD]'] ?? 0;

/**
 * Token ids of a text: characters the vocabulary knows (others, like spaces, are skipped).
 * @param {string} text
 * @param {Record<string, number>} tok2id
 */
export const tokenIds = (text, tok2id) =>
  [...String(text)].filter((c) => c in tok2id).map((c) => tok2id[c]);

/** @param {number[]} ids @param {number} blank */
function extended(ids, blank) {
  const ext = [blank];
  for (const i of ids) ext.push(i, blank);
  return ext;
}

/**
 * log P(text | recording) by the CTC forward algorithm.
 * @param {Float64Array[]} lp
 * @param {string} text
 * @param {Record<string, number>} tok2id
 * @param {number} blank
 */
export function ctcLogprob(lp, text, tok2id, blank) {
  const ext = extended(tokenIds(text, tok2id), blank);
  const T = lp.length;
  const S = ext.length;
  let a = new Array(S).fill(-Infinity);
  a[0] = lp[0][ext[0]];
  if (S > 1) a[1] = lp[0][ext[1]];
  for (let t = 1; t < T; t++) {
    const n = new Array(S);
    for (let s = 0; s < S; s++) {
      let v = logAddExp(a[s], s > 0 ? a[s - 1] : -Infinity);
      if (s >= 2 && ext[s] !== blank && ext[s] !== ext[s - 2]) v = logAddExp(v, a[s - 2]);
      n[s] = v + lp[t][ext[s]];
    }
    a = n;
  }
  return S > 1 ? logAddExp(a[S - 1], a[S - 2]) : a[S - 1];
}

/**
 * Transcription without a dictionary: the best token per frame, without
 * repeats and blanks; "|" (word separator) becomes a space, <special> tokens go.
 * @param {Float64Array[]} lp
 * @param {Record<string, number>} tok2id
 * @param {number} blank
 */
export function greedy(lp, tok2id, blank) {
  /** @type {Record<number, string>} */
  const id2tok = {};
  for (const k in tok2id) id2tok[tok2id[k]] = k;
  let out = '';
  let prev = -1;
  for (const row of lp) {
    let bi = 0;
    for (let v = 1; v < row.length; v++) if (row[v] > row[bi]) bi = v;
    if (bi !== prev && bi !== blank) {
      const tk = id2tok[bi] ?? '';
      out += tk === '|' ? ' ' : /^[<[]/.test(tk) ? '' : tk;
    }
    prev = bi;
  }
  return out;
}

/** Levenshtein distance. @param {string} a @param {string} b */
export function lev(a, b) {
  const A = [...a];
  const B = [...b];
  const d = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    let p = d[0];
    d[0] = i;
    for (let j = 1; j <= B.length; j++) {
      const q = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (A[i - 1] !== B[j - 1] ? 1 : 0));
      p = q;
    }
  }
  return d[B.length];
}

/**
 * Where each token of `text` is in the recording (Viterbi forced alignment):
 * [first frame, frame where the next token starts) per token; the last one
 * runs to the end (its vowel's tail is blank frames). Null when the recording
 * is too short for the text.
 * @param {Float64Array[]} lp
 * @param {string} text
 * @param {Record<string, number>} tok2id
 * @param {number} blank
 * @returns {[number, number][] | null}
 */
export function forcedAlign(lp, text, tok2id, blank) {
  const ids = tokenIds(text, tok2id);
  const ext = extended(ids, blank);
  const T = lp.length;
  const S = ext.length;
  if (!ids.length || T < ids.length) return null;
  let a = new Float64Array(S).fill(-Infinity);
  a[0] = lp[0][ext[0]];
  a[1] = lp[0][ext[1]];
  const back = Array.from({ length: T }, () => new Int32Array(S));
  for (let t = 1; t < T; t++) {
    const n = new Float64Array(S).fill(-Infinity);
    for (let s = 0; s < S; s++) {
      let best = a[s];
      let from = s;
      if (s > 0 && a[s - 1] > best) [best, from] = [a[s - 1], s - 1];
      if (s > 1 && ext[s] !== blank && ext[s] !== ext[s - 2] && a[s - 2] > best)
        [best, from] = [a[s - 2], s - 2];
      n[s] = best + lp[t][ext[s]];
      back[t][s] = from;
    }
    a = n;
  }
  let s = S > 1 && a[S - 2] > a[S - 1] ? S - 2 : S - 1;
  if (a[s] === -Infinity) return null;
  const path = new Int32Array(T);
  for (let t = T - 1; t >= 0; t--) {
    path[t] = s;
    s = back[t][s];
  }
  /** @type {[number, number][]} */
  const spans = ids.map(() => [-1, -1]);
  for (let t = 0; t < T; t++) {
    if (path[t] % 2 === 0) continue;
    const k = (path[t] - 1) / 2;
    if (spans[k][0] < 0) spans[k][0] = t;
    spans[k][1] = t + 1;
  }
  // a token's blanks (the vowel's tail) belong to it, up to the next token
  for (let k = 0; k + 1 < spans.length; k++) spans[k][1] = spans[k + 1][0];
  spans[spans.length - 1][1] = T;
  return spans;
}

/**
 * Silence at the start and end cut off (0.25 s kept): a phone recording is
 * about 3 s, a word about 1 s, and the model's time grows with the length (one
 * WebAssembly thread, no COOP/COEP).
 * @param {Float32Array} x
 * @param {number} sr
 */
export function trimSilence(x, sr) {
  const hop = Math.round(sr * 0.02);
  const n = Math.floor(x.length / hop);
  if (n < 5) return x;
  const e = new Float64Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) s += x[j] * x[j];
    e[i] = Math.sqrt(s / hop);
    peak = Math.max(peak, e[i]);
  }
  if (!peak) return x;
  const thr = peak * 0.08;
  let a = 0;
  let b = n - 1;
  while (a < n && e[a] < thr) a++;
  while (b > a && e[b] < thr) b--;
  const pad = Math.round(0.25 * sr);
  return x.subarray(Math.max(0, a * hop - pad), Math.min(x.length, (b + 1) * hop + pad));
}

/**
 * Zero mean, unit variance (wav2vec2 feature extractor, do_normalize).
 * @param {Float32Array} x
 */
export function normalizeAudio(x) {
  let mean = 0;
  for (const v of x) mean += v;
  mean /= x.length || 1;
  let sd = 0;
  for (const v of x) sd += (v - mean) ** 2;
  sd = Math.sqrt(sd / (x.length || 1)) + 1e-7;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = (x[i] - mean) / sd;
  return out;
}
