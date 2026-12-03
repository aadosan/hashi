/**
 * Microphone recording for the pronunciation check, with timings tested on
 * phones:
 * - the AudioContext is made in the tap (iOS unlocks sound only then);
 * - "listening" only once sound flows (an iPhone gives zeros for a moment);
 * - the noise floor is the quietest part, speech is louder than
 *   max(0.015, 3 x floor); recording ends 0.8 s after speech, with no speech
 *   after 5 s, or after 7 s (HARD_MS when no samples arrive at all);
 * - the microphone stays on KEEP_MS after a word so the next one starts at
 *   once (on an iPhone it turns on late and the start of the word was lost);
 * - hiding the app ends everything.
 */
import { trimSilence } from '../core/pron/ctc.js';

export const SR = 16000;
const KEEP_MS = 15_000;
const HARD_MS = 10_000;

/** @type {{ac: AudioContext, stream: MediaStream, src: MediaStreamAudioSourceNode, timer: any} | null} */
let mic = null;
/** @type {(() => void) | null} */
let abortCur = null;
export const ABORTED = Symbol('aborted');

function micAlive() {
  return (
    mic !== null &&
    mic.ac.state !== 'closed' &&
    mic.stream.getAudioTracks().some((tr) => tr.readyState === 'live')
  );
}

function stopMic() {
  if (!mic) return;
  clearTimeout(mic.timer);
  try {
    mic.src.disconnect();
  } catch {
    // already disconnected
  }
  mic.stream.getTracks().forEach((tr) => tr.stop());
  mic.ac.close().catch(() => {});
  mic = null;
}

/** Ends the current recording and the microphone (app hidden, screen left). */
export function closeMic() {
  abortCur?.();
  stopMic();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', closeMic);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) closeMic();
  });
}

/** Call synchronously in the tap: the running context or a new one. */
export function audioContext() {
  if (micAlive() && mic) {
    clearTimeout(mic.timer);
    return mic.ac;
  }
  stopMic();
  const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
  const ctx = AC ? new AC() : null;
  if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/** @param {AudioContext} ac */
async function openMic(ac) {
  if (micAlive() && mic?.ac === ac) return mic;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    ac.close().catch(() => {});
    throw Object.assign(new Error('mic'), { mic: true });
  }
  if (ac.state === 'suspended') await ac.resume();
  mic = { ac, stream, src: ac.createMediaStreamSource(stream), timer: null };
  return mic;
}

function releaseMicLater() {
  if (!mic) return;
  clearTimeout(mic.timer);
  mic.timer = setTimeout(stopMic, KEEP_MS);
}

/**
 * Resampled to 16 kHz.
 * @param {Float32Array} x
 * @param {number} rate
 */
export async function to16k(x, rate) {
  if (rate === SR) return x;
  const OAC = window.OfflineAudioContext || /** @type {any} */ (window).webkitOfflineAudioContext;
  const off = new OAC(1, Math.ceil((x.length * SR) / rate), SR);
  const buf = off.createBuffer(1, x.length, rate);
  buf.getChannelData(0).set(x);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  return (await off.startRendering()).getChannelData(0);
}

/**
 * Decoded audio (a reference recording) as 16 kHz mono.
 * @param {ArrayBuffer} bytes
 * @param {AudioContext} ac
 */
export async function decode16k(bytes, ac) {
  const buf = await ac.decodeAudioData(bytes);
  return (await to16k(buf.getChannelData(0), buf.sampleRate)).slice();
}

/**
 * Records one word: resolves to 16 kHz audio without the silence around it,
 * null when nothing was said, or ABORTED.
 * @param {AudioContext} ac  from audioContext(), made in the tap
 * @param {() => void} onListening
 * @returns {Promise<Float32Array | null | typeof ABORTED>}
 */
export async function record(ac, onListening) {
  /** @type {Promise<typeof ABORTED>} */
  const aborted = new Promise((res) => {
    abortCur = () => res(ABORTED);
  });
  try {
    const m = await Promise.race([openMic(ac), aborted]);
    if (m === ABORTED) return ABORTED;
    const rate = ac.sampleRate;
    const proc = ac.createScriptProcessor(2048, 1, 1);
    /** @type {Float32Array[]} */
    const chunks = [];
    let n = 0;
    let floor = Infinity;
    let loudRun = 0;
    let started = false;
    let lastLoud = 0;
    let ready = false;
    let waited = 0;
    /** @type {any} */
    let hard = null;
    /** @type {Promise<boolean>} */
    const done = new Promise((res) => {
      hard = setTimeout(() => res(started), HARD_MS);
      proc.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        let s = 0;
        for (let i = 0; i < x.length; i++) s += x[i] * x[i];
        const rms = Math.sqrt(s / x.length);
        if (!ready) {
          waited += x.length / rate;
          if (rms < 1e-5 && waited < 3) return; // the microphone is still turning on
          ready = true;
          onListening();
        }
        chunks.push(new Float32Array(x));
        n += x.length;
        const sec = n / rate;
        floor = Math.min(floor, Math.max(rms, 0.002));
        if (rms > Math.max(0.015, floor * 3)) {
          loudRun++;
          lastLoud = sec;
        } else loudRun = 0;
        if (!started && loudRun >= 2) started = true;
        if ((started && sec - lastLoud > 0.8) || (!started && sec > 5) || sec > 7) res(started);
      };
    });
    m.src.connect(proc);
    proc.connect(ac.destination);
    const spoke = await Promise.race([done, aborted]);
    clearTimeout(hard);
    proc.onaudioprocess = null;
    proc.disconnect();
    try {
      m.src.disconnect(proc);
    } catch {
      // already disconnected
    }
    if (spoke === ABORTED) return ABORTED;
    releaseMicLater();
    if (!spoke) return null;
    const all = new Float32Array(n);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    // a copy of its own: the worker takes the buffer
    return trimSilence(await to16k(all, rate), SR).slice();
  } catch (e) {
    if (!mic || mic.ac !== ac) ac.close().catch(() => {});
    stopMic();
    throw e;
  } finally {
    abortCur = null;
  }
}

/**
 * Float audio as 16-bit PCM bytes (core/ai/tts.js pcmToWav makes the WAV).
 * @param {Float32Array} x
 */
export function pcm16(x) {
  const pcm = new Uint8Array(x.length * 2);
  const v = new DataView(pcm.buffer);
  for (let i = 0; i < x.length; i++)
    v.setInt16(i * 2, Math.max(-1, Math.min(1, x[i])) * 0x7fff, true);
  return pcm;
}
