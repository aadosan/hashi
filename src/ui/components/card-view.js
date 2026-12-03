/**
 * Renders card HTML inside a shadow root with the note type CSS scoped to it
 * (SPEC §4). Card HTML is sanitized with DOMPurify. Handles hint links,
 * replay buttons for [sound:] and TTS, and the type-answer input.
 */
import DOMPurify from 'dompurify';
import { strings } from '../../strings/index.js';
import { toast } from './toast.js';
import { isImeKey } from '../dom.js';

/** @typedef {import('../../core/template/av.js').AvTag} AvTag */

/**
 * @typedef {object} CardViewOptions
 * @property {string} html
 * @property {string} css
 * @property {number} ord              0-based card ordinal (for .cardN)
 * @property {AvTag[]} av
 * @property {boolean} autoplay
 * @property {(filename: string) => Promise<string | null>} [resolveMedia]
 * @property {() => void} [onTypeEnter]  Enter pressed in the type-answer box
 */

const BASE_CSS = `
:host { display: flex; flex-direction: column; }
.card { flex: 1; min-height: 100%; padding: 16px; box-sizing: border-box; overflow-wrap: anywhere; }
.card img { max-width: 100%; height: auto; }
.replay-button { font: inherit; border: 1px solid currentColor; border-radius: 50%; width: 2em; height: 2em;
  background: transparent; color: inherit; cursor: pointer; opacity: .7; vertical-align: middle; padding: 0; }
.replay-button:hover { opacity: 1; }
.typeans-wrap { margin: 12px 0; }
#typeans { font: inherit; width: min(100%, 28em); box-sizing: border-box; padding: 6px 10px; text-align: center;
  border: 1px solid #8888; border-radius: 6px; background: transparent; color: inherit; }
code#typeans { display: inline-block; white-space: pre-wrap; font-family: inherit; text-align: center; }
.typeGood { background-color: #afa; color: black; }
.typeBad { background-color: #faa; color: black; }
.typeMissed { background-color: #ccc; color: black; }
.render-error { color: #c00; font-size: 0.9em; }
.hint { cursor: pointer; }
`;

const NIGHT_FALLBACK_CSS = `
.card.nightMode { color: var(--card-night-text, #e6e9ee); background-color: transparent; }
`;

/** Is the app currently using a dark theme? */
function isDark() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr) return attr === 'dark';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

/** @param {string} html */
function sanitize(html) {
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['rb'],
    ADD_ATTR: ['draggable'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
    ALLOW_DATA_ATTR: true,
  });
}

/**
 * Anki language codes use "_" (ja_JP); BCP 47 uses "-".
 * @param {string} lang
 */
const bcp47 = (lang) => lang.replace('_', '-');

/**
 * Speak a TTS tag. Unknown voices fall back to the default voice for the language.
 * @param {Extract<AvTag, {type: 'tts'}>} tag
 */
function speak(tag) {
  if (!('speechSynthesis' in window)) {
    toast(strings.study.ttsUnavailable);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(tag.text);
    const lang = bcp47(tag.lang);
    u.lang = lang;
    u.rate = tag.speed;
    const voices = speechSynthesis.getVoices();
    const named = tag.voices
      .map((v) => voices.find((x) => x.name === v || x.voiceURI === v))
      .find(Boolean);
    const forLang =
      voices.find((v) => v.lang === lang) ??
      voices.find((v) => v.lang.startsWith(lang.split('-')[0]));
    const voice = named ?? forLang;
    if (voice) u.voice = voice;
    u.onend = () => resolve(undefined);
    u.onerror = () => resolve(undefined);
    speechSynthesis.speak(u);
  });
}

let generation = 0;

/** Stop any playing audio/TTS and cancel pending autoplay. */
export function stopAudio() {
  generation++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  current?.pause();
  current = null;
}

/** @type {HTMLAudioElement | null} */
let current = null;

/**
 * @param {AvTag} tag
 * @param {CardViewOptions['resolveMedia']} resolveMedia
 */
async function play(tag, resolveMedia) {
  if (tag.type === 'tts') return speak(tag);
  const url = resolveMedia ? await resolveMedia(tag.filename) : null;
  if (!url) {
    toast(strings.study.mediaMissing);
    return;
  }
  return new Promise((resolve) => {
    current = new Audio(url);
    current.onended = () => resolve(undefined);
    current.onerror = () => resolve(undefined);
    current.play().catch(() => resolve(undefined));
  });
}

/**
 * Render a card into `host` (creates the shadow root on first use).
 * @param {HTMLElement} host
 * @param {CardViewOptions} opts
 * @returns {{typedAnswer: () => string, focusInput: () => void}}
 */
export function renderCardView(host, opts) {
  stopAudio();
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const dark = isDark();
  // the note type styles the card itself in night mode (.card.nightMode / .night_mode.card);
  // a stray .nightMode rule for something else (e.g. .nightMode .cloze) does not count,
  // or a white `.card` background stays white in dark mode
  const usesNight = /\.card\.night_?mode\b|\.night_?mode\.card\b/i.test(opts.css);
  const style = document.createElement('style');
  style.textContent = BASE_CSS + opts.css + (dark && !usesNight ? NIGHT_FALLBACK_CSS : '');
  const card = document.createElement('div');
  card.className = `card card${opts.ord + 1}${dark ? ' nightMode night_mode' : ''}`;
  card.innerHTML = sanitize(opts.html);
  root.replaceChildren(style, card);

  card.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const hint = target.closest('a.hint[data-hint]');
    if (hint) {
      e.preventDefault();
      const box = root.getElementById(/** @type {string} */ (hint.getAttribute('data-hint')));
      if (box) box.style.display = 'block';
      /** @type {HTMLElement} */ (hint).style.display = 'none';
      return;
    }
    const btn = target.closest('[data-av]');
    if (btn) {
      e.preventDefault();
      const idx = Number((btn.getAttribute('data-av') ?? '').split(':')[1]);
      stopAudio();
      const tag = opts.av[idx];
      if (tag) play(tag, opts.resolveMedia);
    }
  });

  // load images from local media when available (M2); keep the original src otherwise
  if (opts.resolveMedia) {
    for (const img of card.querySelectorAll('img[src]')) {
      const src = img.getAttribute('src') ?? '';
      if (/^(https?:|data:|blob:)/.test(src)) continue;
      opts.resolveMedia(decodeURIComponent(src)).then((url) => {
        if (url) img.setAttribute('src', url);
      });
    }
  }

  const input = /** @type {HTMLInputElement | null} */ (card.querySelector('input#typeans'));
  if (input) {
    input.placeholder = strings.study.typeHere;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing must not trigger study shortcuts
      if (e.key === 'Enter' && !isImeKey(e)) {
        e.preventDefault();
        opts.onTypeEnter?.();
      }
    });
  }

  if (opts.autoplay && opts.av.length) {
    const gen = generation;
    (async () => {
      for (const tag of opts.av) {
        if (gen !== generation) return; // a newer card was rendered
        await play(tag, opts.resolveMedia);
      }
    })();
  }

  return {
    typedAnswer: () => input?.value ?? '',
    focusInput: () => input?.focus(),
  };
}
