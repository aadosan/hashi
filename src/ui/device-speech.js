/**
 * Pronunciation with the device's own voices (Web Speech API): the fallback
 * when Azure (services/tts.js) cannot be reached, offline or on an error.
 * Nothing is stored. The kana reading is spoken when the card has one, so a
 * kanji with several readings is said the way the card teaches it.
 *
 * The device voice of each speaker button and study language is a per-device
 * preference (voices differ between devices): readPref(deviceVoiceKey(slot, lang)).
 */
import { readPref } from './dom.js';
import { LANGUAGES } from '../core/lang/languages.js';

/** @typedef {import('../core/ai/tts.js').VoiceSlot} VoiceSlot */
/** @typedef {import('../core/lang/languages.js').StudyLanguage} StudyLanguage */

/**
 * Japanese keeps the keys from before languages.
 * @param {VoiceSlot} slot
 * @param {StudyLanguage} [lang]
 */
export const deviceVoiceKey = (slot, lang = 'ja') =>
  lang === 'ja' ? `tts.deviceVoice.${slot}` : `tts.deviceVoice.${lang}.${slot}`;

// names of the usual system voices (Apple, Microsoft, Google)
const MALE_RE =
  /\b(otoya|hattori|ichiro|keita|daichi|naoki|masaru|krzysztof|marek|adam|guy|daniel|alex|aaron|fred|tom|david|mark|male)\b/i;

export const deviceSpeechAvailable = () =>
  typeof window !== 'undefined' && 'speechSynthesis' in window;

/**
 * This device's voices for a language. Browsers load the list late
 * (voiceschanged), so this waits for it a moment.
 * @param {StudyLanguage} [lang]
 * @returns {Promise<SpeechSynthesisVoice[]>}
 */
export async function deviceVoices(lang = 'ja') {
  if (!deviceSpeechAvailable()) return [];
  const own = () => speechSynthesis.getVoices().filter((v) => v.lang.split(/[-_]/)[0] === lang);
  if (speechSynthesis.getVoices().length) return own();
  await new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      resolve(undefined);
    };
    speechSynthesis.addEventListener('voiceschanged', done);
    setTimeout(done, 1500);
  });
  return own();
}

/**
 * The voice a button uses: the chosen one, else one that sounds like the
 * button (a male name for the blue one), else the first voice of the language.
 * @param {SpeechSynthesisVoice[]} voices
 * @param {VoiceSlot} slot
 * @param {string} chosen  voiceURI, '' for automatic
 */
export function pickDeviceVoice(voices, slot, chosen) {
  return (
    voices.find((v) => v.voiceURI === chosen) ??
    voices.find((v) => MALE_RE.test(v.name) === (slot === 'm')) ??
    voices[0]
  );
}

/**
 * Lets speech start later in this tap's task chain: iOS speaks only after a
 * first utterance inside a user gesture. Call it in the tap's handler.
 */
export function unlockDeviceSpeech() {
  if (!deviceSpeechAvailable()) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}

/**
 * Says the item with the button's device voice. Resolves when it ends; rejects
 * when the device cannot speak.
 * @param {import('../core/ai/tts.js').SpeechItem} item
 * @param {VoiceSlot} slot
 * @param {string} [voiceURI]  default: the preference
 */
export async function speakOnDevice(
  item,
  slot,
  voiceURI = readPref(deviceVoiceKey(slot, item.lang), ''),
) {
  if (!deviceSpeechAvailable()) throw new Error('no speech synthesis');
  const lang = item.lang ?? 'ja';
  const voices = await deviceVoices(lang);
  const u = new SpeechSynthesisUtterance(item.reading || item.text);
  u.lang = LANGUAGES[lang].locale;
  u.rate = 0.9;
  const voice = pickDeviceVoice(voices, slot, voiceURI);
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  await new Promise((resolve, reject) => {
    u.onend = () => resolve(undefined);
    u.onerror = (e) =>
      e.error === 'interrupted' || e.error === 'canceled' ? resolve(undefined) : reject(e);
    speechSynthesis.speak(u);
  });
}

export function stopDeviceSpeech() {
  if (deviceSpeechAvailable()) speechSynthesis.cancel();
}
