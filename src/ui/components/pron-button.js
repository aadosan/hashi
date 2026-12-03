/**
 * Microphone button next to the speakers: say the card's word and see whether
 * it sounds right (services/pron.js).
 * - Polish (for a Japanese speaker): "Good!" or "Sounds like
 *   …" with a tip.
 * - Japanese: vowel length and っ, and the pitch per mora against the Azure
 *   recording of the last played speaker, as a chart (you vs model voice).
 * Recording ends by itself after speech (ui/mic.js); a second tap while
 * listening stops it. The result opens under the buttons with the learner's
 * recording to play back.
 */
import { h, readPref } from '../dom.js';
import { strings } from '../../strings/index.js';
import { pcmToWav } from '../../core/ai/tts.js';
import { speakablePl, PL_THRESHOLD } from '../../core/pron/pl.js';
import { kanaOf, JA_THRESHOLD } from '../../core/pron/ja.js';
import { ABORTED, SR, audioContext, closeMic, decode16k, pcm16, record } from '../mic.js';
import { playLoaded } from './speak-button.js';
import { keyBadge, withKey } from '../shortcuts.js';

/** @typedef {import('../../services/pron.js').PronLanguage} PronLanguage */
/** @typedef {import('../../core/ai/tts.js').SpeechItem} SpeechItem */
/** @typedef {import('../../core/ai/tts.js').VoiceSlot} VoiceSlot */

const t = strings.pron;
/** How long a check waits for the model voice's recording (Azure) after the learner has spoken. */
const REF_MS = 6000;
const SVG = 'http://www.w3.org/2000/svg';

/** Device setting (Settings > Audio). */
export const pronEnabled = () => readPref('pron.enabled', true) !== false;

/**
 * The checked text and language of a speech item, or null when it cannot be checked.
 * @param {SpeechItem} item
 * @returns {{lang: PronLanguage, text: string} | null}
 */
export function pronTarget(item) {
  const lang = item.lang ?? 'ja';
  if (lang === 'pl') {
    const text = speakablePl(item.text);
    return text ? { lang, text } : null;
  }
  if (lang === 'ja') {
    const text = kanaOf(item);
    return text ? { lang, text } : null;
  }
  return null;
}

/** Threshold; localStorage pref `pronThr.<lang>` overrides it while it is being tuned. @param {PronLanguage} lang */
function threshold(lang) {
  const v = Number(readPref(`pronThr.${lang}`, NaN));
  return Number.isFinite(v) ? v : lang === 'pl' ? PL_THRESHOLD : JA_THRESHOLD;
}

export function micIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'speak-icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute(
    'd',
    'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5.5 11a6.5 6.5 0 0 0 13 0 M12 17.5V21',
  );
  svg.append(path);
  return svg;
}

/**
 * @param {{
 *   pron: import('../../services/pron.js').PronService,
 *   tts: import('../../services/tts.js').TtsService,
 *   item: SpeechItem,
 *   refSlot?: () => VoiceSlot,
 * }} o
 * @returns {{button: HTMLButtonElement, panel: HTMLElement, check: () => void} | null}
 */
export function pronButton({ pron, tts, item, refSlot: slotOf = () => 'f' }) {
  /** @returns {VoiceSlot} */
  const refSlot = () => (slotOf() === 'm' ? 'm' : 'f');
  if (!pronEnabled() || typeof Worker === 'undefined' || !navigator.mediaDevices?.getUserMedia)
    return null;
  const target = pronTarget(item);
  if (!target) return null;
  const { lang, text } = target;
  pron.preload(lang);

  const panel = h('div', { class: 'pron-result', 'aria-live': 'polite', hidden: true });
  const button = /** @type {HTMLButtonElement} */ (
    h(
      'button',
      {
        type: 'button',
        class: 'speak-btn pron-btn',
        title: withKey(t.check, 'pron'),
        'aria-label': t.check,
        onclick: () => check(),
      },
      micIcon(),
      keyBadge('pron'),
    )
  );
  let busy = false;
  let listening = false;
  // Japanese: the model voice's recording kept on this device, analysed now (no new Azure clip)
  if (lang === 'ja' && tts.available)
    (async () => {
      const url = await tts.local(item, refSlot());
      if (!url) return;
      const ac = new OfflineAudioContext(1, 1, SR);
      const ref = await decode16k(await (await fetch(url)).arrayBuffer(), /** @type {any} */ (ac));
      pron.prepareRef({ lang, text, refKey: `${refSlot()}|${text}`, ref });
    })().catch((e) => console.warn('[pron] reference ahead', e));

  /** @param {'listening' | 'checking' | 'info' | 'idle'} state @param {string} [msg] */
  function status(state, msg = '') {
    button.classList.toggle('is-listening', state === 'listening');
    button.classList.toggle('pending', state === 'checking');
    if (state === 'idle') {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    panel.dataset.state = state;
    panel.replaceChildren(h('p', { class: 'pron-msg' }, msg));
  }

  /** @param {{stage: 'download', percent: number | null} | {stage: 'starting'}} s */
  const engineStatus = (s) =>
    status('info', s.stage === 'starting' ? t.starting : t.loading(s.percent));

  /**
   * The model voice's audio at 16 kHz (Japanese pitch), or null.
   * @param {AudioContext} ac
   */
  async function reference(ac) {
    if (!tts.available) return null;
    const load = (async () => {
      const { url } = await tts.load(item, refSlot());
      return decode16k(await (await fetch(url)).arrayBuffer(), ac);
    })();
    // a slow network must not hold the result: without the model voice there is no pitch comparison
    const late = new Promise((res) => setTimeout(() => res(null), REF_MS));
    try {
      return await Promise.race([load, late]);
    } catch (e) {
      console.warn('[pron] reference', e);
      return null;
    }
  }

  async function check() {
    if (listening) {
      closeMic();
      return;
    }
    if (busy) return;
    busy = true;
    // in the tap: the AudioContext (iOS)
    const ac = audioContext();
    try {
      if (!ac) throw new Error('AudioContext');
      const refP = lang === 'ja' ? reference(ac) : Promise.resolve(null);
      await pron.engine(lang, engineStatus);
      status('info', t.micOn);
      listening = true;
      // dev only: window.__pronAudio(text) gives a recording instead of the microphone (tests)
      const stub = import.meta.env.DEV ? /** @type {any} */ (window).__pronAudio : null;
      const audio = stub
        ? await stub(text)
        : await record(ac, () => status('listening', t.listening(text)));
      listening = false;
      if (audio === ABORTED) {
        status('idle');
        return;
      }
      if (!audio) {
        status('info', t.silence);
        return;
      }
      status('checking', t.checking);
      const mine = pcmToWav(pcm16(audio), SR);
      const ref = await refP;
      const r = await pron.judge({
        lang,
        audio,
        text,
        thr: threshold(lang),
        ref,
        refKey: `${refSlot()}|${text}`,
        word: item.text,
      });
      /** @type {any} */ (window).__pronLast = { text, ...r };
      show(r, mine);
    } catch (e) {
      const err = /** @type {any} */ (e);
      status('info', err?.mic ? t.noMic : t.failed(err?.message ?? String(e)));
      console.warn('[pron]', e);
    } finally {
      listening = false;
      busy = false;
    }
  }

  /** @param {any} r @param {Uint8Array} mine  WAV */
  function show(r, mine) {
    button.classList.remove('is-listening', 'pending');
    const play = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-text pron-play',
        onclick: () =>
          playLoaded(async () =>
            URL.createObjectURL(new Blob([/** @type {BlobPart} */ (mine)], { type: 'audio/wav' })),
          ).catch(() => {}),
      },
      `▶ ${t.playMine}`,
    );
    panel.hidden = false;
    if (r.unclear) {
      button.dataset.result = 'unclear';
      panel.dataset.state = 'info';
      panel.replaceChildren(
        h('p', { class: 'pron-msg' }, t.unclear(text)),
        r.heard && h('p', { class: 'pron-tip' }, t.heard(r.heard)),
        play,
      );
      reveal();
      return;
    }
    if (lang === 'pl') {
      button.dataset.result = r.err ? 'bad' : 'good';
      panel.dataset.state = r.err ? 'bad' : 'good';
      const tip = r.err && r.kind ? /** @type {Record<string, string>} */ (t.tips)[r.kind] : '';
      panel.replaceChildren(
        h('p', { class: 'pron-msg' }, r.err ? t.bad(r.v) : t.good),
        tip && h('p', { class: 'pron-tip' }, tip),
        h('div', { class: 'pron-foot' }, play, h('span', { class: 'pron-note' }, t.notePl)),
      );
      reveal();
      return;
    }
    const pitch = r.pitch;
    const cmp = pitch?.compare;
    const pitchOk = cmp ? cmp.ok : null;
    const allOk = !r.err && pitchOk !== false;
    button.dataset.result = allOk ? 'good' : 'bad';
    panel.dataset.state = allOk ? 'good' : 'bad';
    const tip = r.err && r.kind ? /** @type {Record<string, string>} */ (t.tipsJa)[r.kind] : '';
    panel.replaceChildren(
      h(
        'div',
        { class: `pron-line ${r.err ? 'bad' : 'good'}` },
        h('strong', null, t.length),
        h('span', null, r.err ? t.bad(r.v) : t.lengthGood),
        tip && h('span', { class: 'pron-tip' }, tip),
      ),
      h(
        'div',
        { class: `pron-line ${pitchOk === false ? 'bad' : pitchOk ? 'good' : 'info'}` },
        h('strong', null, t.pitch),
        h('span', null, pitchMessage(pitch)),
        pitch?.accent &&
          h(
            'span',
            { class: 'pron-tip' },
            t.accentLabel(t.accentTypes[pitch.accent.type], pitch.accent.n),
          ),
      ),
      pitch?.user && pitchChart(pitch),
      h(
        'div',
        { class: 'pron-foot' },
        play,
        h('span', { class: 'pron-note' }, t.noteJa, pitch?.accent && ` ${t.accentCredit}`),
      ),
    );
    reveal();
  }

  /** The result above the rating bar (sticky at the bottom; .pron-result scroll-margin). */
  function reveal() {
    requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  return { button, panel, check };
}

/** @param {any} pitch */
function pitchMessage(pitch) {
  if (!pitch?.user || !pitch.user.levels.some(Number.isFinite)) return t.pitchNone;
  if (!pitch.compare) return t.pitchNoRef;
  const bad = pitch.compare.steps.find((/** @type {any} */ s) => !s.ok);
  if (!bad) return t.pitchGood;
  const ms = pitch.user.morae;
  return bad.ref === 'level'
    ? t.pitchLevel(ms[bad.from], ms[bad.to])
    : t.pitchStep(ms[bad.from], ms[bad.to], t.dirs[/** @type {'up' | 'down'} */ (bad.ref)]);
}

/**
 * The learner's pitch and the model voice's on one mora axis, with the
 * dictionary's accent as the usual line over the high morae (strip at the bottom).
 * @param {{user: import('../../core/pron/pitch.js').PitchTrack,
 *   ref: import('../../core/pron/pitch.js').PitchTrack | null,
 *   compare: {steps: {from: number, to: number, ok: boolean}[]} | null,
 *   accent?: {n: number, type: string, pattern: ('H' | 'L')[]} | null}} pitch
 */
export function pitchChart(pitch) {
  const ms = pitch.user.morae;
  const n = ms.length;
  const W = 320;
  const H = 150;
  const L = 6;
  const R = 6;
  const top = 10;
  const strip = pitch.accent ? 20 : 0;
  const bottom = 30 + strip;
  const slot = (W - L - R) / n;
  const tracks = [pitch.ref, pitch.user].filter(Boolean);
  const ys = tracks.flatMap((tr) =>
    /** @type {any} */ (tr).points.map((/** @type {number[]} */ p) => p[1]),
  );
  let lo = Math.max(-9, Math.min(-3, ...ys));
  let hi = Math.min(9, Math.max(3, ...ys));
  const pad = (hi - lo) * 0.1;
  lo -= pad;
  hi += pad;
  const X = (/** @type {number} */ x) => L + x * slot;
  const Y = (/** @type {number} */ y) =>
    top + ((hi - Math.max(lo, Math.min(hi, y))) / (hi - lo)) * (H - top - bottom);
  const el = (/** @type {string} */ tag, /** @type {Record<string, string | number>} */ attrs) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pitch-chart', role: 'img' });
  svg.setAttribute('aria-label', `${t.pitch}: ${ms.join('・')}`);
  const wrong = new Set((pitch.compare?.steps ?? []).filter((s) => !s.ok).map((s) => s.to));
  for (let k = 0; k < n; k++) {
    svg.append(
      el('rect', {
        x: X(k),
        y: top,
        width: slot,
        height: H - top - bottom,
        class: wrong.has(k) ? 'pc-slot pc-wrong' : k % 2 ? 'pc-slot pc-alt' : 'pc-slot',
      }),
    );
    const label = el('text', {
      x: X(k + 0.5),
      y: H - 10,
      class: 'pc-mora',
      'text-anchor': 'middle',
    });
    label.textContent = ms[k];
    svg.append(label);
  }
  svg.append(el('line', { x1: L, x2: W - R, y1: Y(0), y2: Y(0), class: 'pc-zero' }));
  if (pitch.accent) {
    // high = upper line, low = lower line, joined where the pitch changes
    const yHi = H - bottom + 6;
    const yLo = yHi + 10;
    const pts = pitch.accent.pattern.flatMap((p, k) => {
      const y = p === 'H' ? yHi : yLo;
      return [`${(X(k) + 4).toFixed(1)},${y}`, `${(X(k + 1) - 4).toFixed(1)},${y}`];
    });
    svg.append(el('polyline', { points: pts.join(' '), class: 'pc-accent' }));
  }
  /** @param {import('../../core/pron/pitch.js').PitchTrack} tr @param {string} cls */
  const draw = (tr, cls) => {
    /** @type {number[][][]} */
    const runs = [];
    let prev = -Infinity;
    for (const p of tr.points) {
      if (p[0] - prev > 0.35 || !runs.length) runs.push([]);
      runs[runs.length - 1].push(p);
      prev = p[0];
    }
    for (const run of runs)
      svg.append(
        el('polyline', {
          points: run.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' '),
          class: `pc-line ${cls}`,
        }),
      );
    tr.levels.forEach((v, k) => {
      if (Number.isFinite(v))
        svg.append(el('circle', { cx: X(k + 0.5), cy: Y(v), r: 3.5, class: `pc-dot ${cls}` }));
    });
  };
  if (pitch.ref) draw(pitch.ref, 'pc-ref');
  draw(pitch.user, 'pc-user');
  return h(
    'figure',
    { class: 'pitch' },
    svg,
    h(
      'figcaption',
      { class: 'pitch-legend' },
      h('span', { class: 'pl-user' }, t.you),
      pitch.ref && h('span', { class: 'pl-ref' }, t.reference),
      pitch.accent && h('span', { class: 'pl-accent' }, t.dictionary),
    ),
  );
}
