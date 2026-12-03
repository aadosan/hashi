/**
 * Pitch accent: the voice's pitch (F0, YIN) per mora of a recording, and the
 * learner's pattern compared with the reference voice's (Azure).
 *
 * The morae are found in each recording by forced alignment of the reading
 * (core/pron/ctc.js forcedAlign; model frames are 20 ms, pitch frames 10 ms).
 * Pitch is in semitones from the speaker's median, so a man and a woman
 * compare. Devoiced vowels (す, し between voiceless consonants) have no pitch:
 * those morae are skipped. Pure.
 */
import { morae } from './ja.js';

export const PITCH_HOP_S = 0.01;
/** Model frame / pitch frame. */
const FRAMES_PER_TOKEN_FRAME = 2;

/**
 * F0 per 10 ms frame (Hz, 0 = unvoiced), YIN (de Cheveigné & Kawahara 2002)
 * with a median filter against octave jumps.
 * @param {Float32Array} x
 * @param {number} sr
 * @param {{fmin?: number, fmax?: number, threshold?: number}} [o]
 */
export function yin(x, sr, o = {}) {
  const fmin = o.fmin ?? 60;
  const fmax = o.fmax ?? 500;
  // 0.35: low, creaky male voices lose most frames at the usual 0.1-0.2
  const threshold = o.threshold ?? 0.35;
  const hop = Math.round(sr * PITCH_HOP_S);
  const win = Math.round(sr * 0.025);
  const tmin = Math.floor(sr / fmax);
  const tmax = Math.ceil(sr / fmin);
  const n = Math.max(0, Math.floor((x.length - win - tmax) / hop) + 1);
  const rms = new Float64Array(n);
  let peak = 0;
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let j = f * hop; j < f * hop + win; j++) s += x[j] * x[j];
    rms[f] = Math.sqrt(s / win);
    peak = Math.max(peak, rms[f]);
  }
  const f0 = new Float32Array(n);
  const d = new Float64Array(tmax + 2);
  for (let f = 0; f < n; f++) {
    if (rms[f] < Math.max(peak * 0.1, 1e-4)) continue;
    const i0 = f * hop;
    d[0] = 1;
    let sum = 0;
    for (let tau = 1; tau <= tmax + 1; tau++) {
      let s = 0;
      for (let j = 0; j < win; j++) {
        const e = x[i0 + j] - x[i0 + j + tau];
        s += e * e;
      }
      sum += s;
      d[tau] = sum > 0 ? (s * tau) / sum : 1;
    }
    let tau = -1;
    for (let t = tmin; t <= tmax; t++) {
      if (d[t] < threshold) {
        while (t + 1 <= tmax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) continue;
    const a = d[tau - 1];
    const b = d[tau];
    const c = d[tau + 1];
    const den = a - 2 * b + c;
    const t2 = den ? tau + (a - c) / (2 * den) : tau;
    f0[f] = sr / t2;
  }
  return fixOctaves(medianFilter(f0, 5));
}

/**
 * Halves / doubles values an octave away from the recording's median (YIN
 * picks half the period on creaky voices).
 * @param {Float32Array} f0
 */
function fixOctaves(f0) {
  const mid = median([...f0].filter((v) => v > 0));
  if (!Number.isFinite(mid)) return f0;
  return f0.map((v) => (!v ? 0 : v > mid * 1.7 ? v / 2 : v < mid / 1.7 ? v * 2 : v));
}

/** @param {Float32Array} f0 @param {number} size */
function medianFilter(f0, size) {
  const out = new Float32Array(f0.length);
  const h = Math.floor(size / 2);
  for (let i = 0; i < f0.length; i++) {
    if (!f0[i]) continue;
    const w = [];
    for (let j = Math.max(0, i - h); j <= Math.min(f0.length - 1, i + h); j++)
      if (f0[j]) w.push(f0[j]);
    w.sort((p, q) => p - q);
    out[i] = w[Math.floor(w.length / 2)];
  }
  return out;
}

/** @param {number[]} xs */
const median = (xs) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Character spans (model frames) merged into mora spans (pitch frames).
 * @param {[number, number][]} charSpans  one per kana character
 * @param {string} kana
 * @returns {[number, number][]}
 */
export function moraSpans(charSpans, kana) {
  /** @type {[number, number][]} */
  const out = [];
  let c = 0;
  for (const m of morae(kana)) {
    const first = charSpans[c];
    const last = charSpans[c + [...m].length - 1];
    out.push([first[0] * FRAMES_PER_TOKEN_FRAME, last[1] * FRAMES_PER_TOKEN_FRAME]);
    c += [...m].length;
  }
  return out;
}

/** Semitones from a mora's median beyond which a pitch value is dropped. */
const OUTLIER = 4;

/**
 * @typedef {object} PitchTrack
 * @property {string[]} morae
 * @property {number[]} levels           median semitones per mora (NaN: no pitch)
 * @property {[number, number][]} points [x, semitones]; x = mora index + position in the mora (0..1)
 * @property {number[]} durations        seconds per mora
 */

/**
 * The pitch of each mora of a recording.
 * @param {Float32Array} f0       yin() of the recording
 * @param {[number, number][]} spans  moraSpans() (pitch frames)
 * @param {string} kana
 * @returns {PitchTrack}
 */
export function pitchTrack(f0, spans, kana) {
  const start = spans[0]?.[0] ?? 0;
  const end = spans[spans.length - 1]?.[1] ?? 0;
  const voiced = [];
  for (let f = start; f < Math.min(end, f0.length); f++) if (f0[f]) voiced.push(f0[f]);
  const ref = median(voiced);
  const st = (/** @type {number} */ hz) => 12 * Math.log2(hz / ref);
  /** @type {number[]} */
  const levels = [];
  /** @type {[number, number][]} */
  const points = [];
  spans.forEach(([a, b], k) => {
    /** @type {[number, number][]} */
    const pts = [];
    for (let f = a; f < Math.min(b, f0.length); f++)
      if (f0[f]) pts.push([k + (f - a + 0.5) / Math.max(1, b - a), st(f0[f])]);
    // a voice fading out (creak, breath) gives stray values: off the mora's median by > OUTLIER
    const mid = median(pts.map((p) => p[1]));
    const kept = pts.filter((p) => Math.abs(p[1] - mid) <= OUTLIER);
    points.push(...kept);
    levels.push(kept.length >= 2 ? median(kept.map((p) => p[1])) : NaN);
  });
  return {
    morae: morae(kana),
    levels,
    points,
    durations: spans.map(([a, b]) => (b - a) * PITCH_HOP_S),
  };
}

/** A move the reference makes between two morae, in semitones. */
export const PITCH_STEP = 1.5;
/** How far the learner must move the same way. */
const USER_STEP = 0.5;
/** A jump where the reference stays level. */
const USER_JUMP = 3;

/**
 * @typedef {object} PitchStep
 * @property {number} from   mora index
 * @property {number} to     mora index (next mora with pitch)
 * @property {'up' | 'down' | 'level'} ref
 * @property {'up' | 'down' | 'level'} user
 * @property {boolean} ok
 */

/** @param {number} delta @param {number} step */
const dir = (delta, step) => (delta >= step ? 'up' : delta <= -step ? 'down' : 'level');

/**
 * Steps between neighbouring morae with pitch in both recordings: where the
 * reference goes up or down, the learner must go the same way; where it stays
 * level, a big jump is a mistake.
 * @param {number[]} ref   reference levels
 * @param {number[]} user  learner's levels (same morae)
 * @returns {{steps: PitchStep[], ok: boolean, score: number | null}}
 */
export function comparePitch(ref, user) {
  const idx = ref
    .map((_, k) => k)
    .filter((k) => Number.isFinite(ref[k]) && Number.isFinite(user[k]));
  /** @type {PitchStep[]} */
  const steps = [];
  for (let i = 1; i < idx.length; i++) {
    const a = idx[i - 1];
    const b = idx[i];
    const rd = ref[b] - ref[a];
    const ud = user[b] - user[a];
    const r = dir(rd, PITCH_STEP);
    const ok =
      r === 'level' ? Math.abs(ud) < USER_JUMP : r === 'up' ? ud >= USER_STEP : ud <= -USER_STEP;
    steps.push({
      from: a,
      to: b,
      ref: r,
      user: dir(ud, r === 'level' ? USER_JUMP : USER_STEP),
      ok,
    });
  }
  const judged = steps.filter((s) => s.ref !== 'level' || !s.ok);
  const good = steps.filter((s) => s.ok && s.ref !== 'level').length;
  const total =
    steps.filter((s) => s.ref !== 'level').length + judged.filter((s) => s.ref === 'level').length;
  return { steps, ok: steps.every((s) => s.ok), score: total ? good / total : null };
}
