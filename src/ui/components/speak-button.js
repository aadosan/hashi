/**
 * Speaker buttons: play the pronunciation of the card's Japanese in the
 * female (pink) or the male (blue) Azure voice chosen in Settings. Azure makes
 * the audio on the first press (the button pulses meanwhile) and it is kept
 * for every device (services/tts.js). Offline or when Azure fails, the
 * device's voice for that button speaks instead (ui/device-speech.js).
 * "Again" (↻) makes the last played button's audio anew (a word that came out
 * wrong, a new voice).
 *
 * iOS lets a page play sound only from a tap. The audio arrives after the tap,
 * so one shared <audio> element is started (silently) in the tap itself and
 * reused for the real clip.
 */
import { h } from '../dom.js';
import { keyBadge, withKey } from '../shortcuts.js';
import { strings } from '../../strings/index.js';
import { AiError } from '../../services/ai.js';
import { pcmToWav } from '../../core/ai/tts.js';
import { toast } from './toast.js';
import {
  deviceSpeechAvailable,
  speakOnDevice,
  stopDeviceSpeech,
  unlockDeviceSpeech,
} from '../device-speech.js';

/** @typedef {import('../../core/ai/tts.js').VoiceSlot} VoiceSlot */

const t = strings.tts;

/** @type {HTMLAudioElement | null} */
let player = null;
let silence = '';

function unlockPlayer() {
  if (!silence) {
    const wav = pcmToWav(new Uint8Array(480), 24000);
    silence = `data:audio/wav;base64,${btoa(String.fromCharCode(...wav))}`;
  }
  player ??= new Audio();
  player.src = silence;
  player.play().catch(() => {});
  return player;
}

/**
 * Plays audio that is loaded after a tap (call it in the tap's handler).
 * @param {() => Promise<string>} load  resolves to the audio URL
 */
export async function playLoaded(load) {
  const audio = unlockPlayer();
  audio.src = await load();
  await audio.play();
}

/**
 * The message for an AiError code of the speech service.
 * @param {string} code
 */
export function ttsError(code) {
  if (code === 'not_configured') return t.notConfigured;
  if (code === 'key_refused') return t.keyRefused;
  return strings.ai.errors[code] ?? strings.ai.errors.failed;
}

/** Stops the pronunciation (leaving the screen, next card). */
export function stopSpeech() {
  player?.pause();
  stopDeviceSpeech();
}

const SVG = 'http://www.w3.org/2000/svg';

export function speakerIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'speak-icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M4 9v6h4l5 4V5L8 9H4z M16 9a4 4 0 0 1 0 6 M18.5 6.5a7.5 7.5 0 0 1 0 11');
  svg.append(path);
  return svg;
}

/**
 * @param {{
 *   tts: import('../../services/tts.js').TtsService,
 *   getItem: () => import('../../core/ai/tts.js').SpeechItem | null,
 *   keys?: boolean,
 * }} o  getItem is read at each press (the editor's fields change); keys: Study, where
 *   R / Shift+R play them (titles and badges show the keys)
 * @returns {(HTMLElement & {play: (slot?: VoiceSlot) => void, lastSlot: () => VoiceSlot}) | null}  null when neither
 *   Azure (no account) nor the device can speak
 */
export function speakButton({ tts, getItem, keys = false }) {
  if (!tts.available && !deviceSpeechAvailable()) return null;
  let busy = false;
  /** @type {VoiceSlot} */
  let last = 'f';
  /** @param {VoiceSlot} slot */
  const button = (slot) =>
    h(
      'button',
      {
        type: 'button',
        class: `speak-btn speak-${slot}`,
        title: keys ? withKey(t.voices[slot], slot === 'm' ? 'voiceM' : 'voiceF') : t.voices[slot],
        'aria-label': t.voices[slot],
        onclick: () => play(slot, false),
      },
      speakerIcon(),
      keys && keyBadge(slot === 'm' ? 'voiceM' : 'voiceF'),
    );
  const buttons = { f: button('f'), m: button('m') };
  const again = h(
    'button',
    {
      type: 'button',
      class: 'speak-again',
      title: t.regenerate,
      'aria-label': t.regenerate,
      hidden: true,
      onclick: () => play(last, true),
    },
    '↻',
  );
  const el = h('span', { class: 'speak' }, buttons.f, buttons.m, again);

  /** @param {VoiceSlot} slot @param {boolean} regenerate */
  async function play(slot, regenerate) {
    if (busy) return;
    const item = getItem();
    if (!item) {
      toast(t.noJapanese);
      return;
    }
    // both kinds of sound must start inside the tap (iOS)
    const audio = unlockPlayer();
    unlockDeviceSpeech();
    busy = true;
    last = slot;
    const main = buttons[slot];
    const slow = setTimeout(() => {
      main.classList.add('pending');
      main.setAttribute('aria-busy', 'true');
    }, 150);
    const onDevice = () =>
      speakOnDevice(item, slot).catch((e) => {
        console.warn('[tts] device voice', e);
        toast(t.noDeviceVoice, { kind: 'error' });
      });
    try {
      if (!tts.available) onDevice();
      else {
        try {
          const { url } = await tts.load(item, slot, { regenerate });
          // the card changed while the audio was loading: do not speak the old word
          if (!el.isConnected) return;
          audio.src = url;
          await audio.play();
        } catch (e) {
          // Azure unreachable or not set up: the device speaks (a sign-in problem is reported)
          if (!(e instanceof AiError) || e.code === 'auth') throw e;
          console.warn('[tts] Azure failed, device voice', e);
          if (!deviceSpeechAvailable()) throw e;
          if (!el.isConnected) return;
          if (e.code === 'not_configured') toast(t.notConfigured);
          else if (e.code === 'key_refused') toast(t.keyRefused);
          else if (e.code !== 'offline') toast(t.fallback);
          onDevice();
        }
        again.hidden = false;
      }
    } catch (e) {
      const code = e instanceof AiError ? e.code : 'failed';
      if (/** @type {any} */ (e)?.name !== 'NotAllowedError')
        toast(ttsError(code), { kind: 'error' });
      console.warn('[tts]', e);
    } finally {
      clearTimeout(slow);
      busy = false;
      main.classList.remove('pending');
      main.removeAttribute('aria-busy');
    }
  }

  return Object.assign(el, {
    play: (/** @type {VoiceSlot} */ slot = 'f') => play(slot, false),
    /** the last played voice: the pronunciation check compares the pitch with it */
    lastSlot: () => last,
  });
}
