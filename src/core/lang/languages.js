/**
 * Languages the collection can be used to study. A deck has one (Deck.language,
 * inherited by its subdecks), else the collection's (Settings.studyLanguage).
 * The language picks the pronunciation (Azure voices, how a card is read), and
 * later the assistant's presets and the card types of "Add with AI".
 * The language explanations are written in is a separate, per-account setting
 * (Settings.aiLanguage), and the UI language is per device (strings/).
 * Pure.
 */
import { ancestorNames } from '../model/decks.js';

/** @typedef {'ja' | 'pl' | 'en'} StudyLanguage */
/** @typedef {import('../ai/tts.js').VoiceSlot} VoiceSlot */

/**
 * @typedef {object} Voice
 * @property {string} id      Azure voice name
 * @property {string} name    shown in Settings
 * @property {'f' | 'm'} gender
 */

/**
 * @typedef {object} LanguageProfile
 * @property {StudyLanguage} code
 * @property {string} name          English name, used in prompts
 * @property {string} locale        BCP 47, for SSML and device voices
 * @property {Voice[]} voices       Azure neural voices offered per button
 * @property {Record<VoiceSlot, string>} defaultVoices
 * @property {string} sample        said by the voice samples in Settings
 * @property {('explain' | 'examples' | 'kanji' | 'grammar')[]} presets  assistant buttons
 *                                  (with "Improve this card" for leeches)
 */

/** @type {Record<StudyLanguage, LanguageProfile>} */
export const LANGUAGES = {
  ja: {
    code: 'ja',
    name: 'Japanese',
    locale: 'ja-JP',
    voices: [
      { id: 'ja-JP-NanamiNeural', name: 'Nanami', gender: 'f' },
      { id: 'ja-JP-AoiNeural', name: 'Aoi', gender: 'f' },
      { id: 'ja-JP-MayuNeural', name: 'Mayu', gender: 'f' },
      { id: 'ja-JP-ShioriNeural', name: 'Shiori', gender: 'f' },
      { id: 'ja-JP-KeitaNeural', name: 'Keita', gender: 'm' },
      { id: 'ja-JP-DaichiNeural', name: 'Daichi', gender: 'm' },
      { id: 'ja-JP-NaokiNeural', name: 'Naoki', gender: 'm' },
      { id: 'ja-JP-MasaruMultilingualNeural', name: 'Masaru', gender: 'm' },
    ],
    defaultVoices: { f: 'ja-JP-NanamiNeural', m: 'ja-JP-KeitaNeural' },
    sample: 'こんにちは。日本語を勉強しています。',
    presets: ['explain', 'examples', 'kanji'],
  },
  pl: {
    code: 'pl',
    name: 'Polish',
    locale: 'pl-PL',
    voices: [
      { id: 'pl-PL-ZofiaNeural', name: 'Zofia', gender: 'f' },
      { id: 'pl-PL-AgnieszkaNeural', name: 'Agnieszka', gender: 'f' },
      { id: 'pl-PL-MarekNeural', name: 'Marek', gender: 'm' },
    ],
    defaultVoices: { f: 'pl-PL-ZofiaNeural', m: 'pl-PL-MarekNeural' },
    sample: 'Dzień dobry. Uczę się polskiego.',
    presets: ['explain', 'examples', 'grammar'],
  },
  en: {
    code: 'en',
    name: 'English',
    locale: 'en-US',
    voices: [
      { id: 'en-US-JennyNeural', name: 'Jenny', gender: 'f' },
      { id: 'en-US-AvaNeural', name: 'Ava', gender: 'f' },
      { id: 'en-US-AriaNeural', name: 'Aria', gender: 'f' },
      { id: 'en-US-GuyNeural', name: 'Guy', gender: 'm' },
      { id: 'en-US-AndrewNeural', name: 'Andrew', gender: 'm' },
      { id: 'en-US-BrianNeural', name: 'Brian', gender: 'm' },
    ],
    defaultVoices: { f: 'en-US-JennyNeural', m: 'en-US-GuyNeural' },
    sample: 'Hello. I am learning English.',
    presets: ['explain', 'examples', 'grammar'],
  },
};

/** @type {StudyLanguage[]} */
export const STUDY_LANGUAGES = ['ja', 'pl', 'en'];
export const DEFAULT_STUDY_LANGUAGE = /** @type {StudyLanguage} */ ('ja');

/** @param {unknown} v @returns {v is StudyLanguage} */
export const isStudyLanguage = (v) => STUDY_LANGUAGES.includes(/** @type {any} */ (v));

/**
 * The profile a voice belongs to, by its locale prefix.
 * @param {string} voice  Azure voice name
 * @returns {LanguageProfile | undefined}
 */
export const languageOfVoice = (voice) =>
  Object.values(LANGUAGES).find((l) => l.voices.some((v) => v.id === voice));

/**
 * The language a deck is studied in: its own, else the nearest parent's, else
 * the collection's.
 * @param {{byId: Map<number, {name: string, language?: StudyLanguage}>, byName: Map<string, {language?: StudyLanguage}>}} tree
 * @param {number} deckId
 * @param {StudyLanguage} fallback  Settings.studyLanguage
 * @returns {StudyLanguage}
 */
export function deckLanguage(tree, deckId, fallback) {
  const deck = tree.byId.get(deckId);
  if (!deck) return fallback;
  if (deck.language) return deck.language;
  for (const name of ancestorNames(deck.name)) {
    const lang = tree.byName.get(name)?.language;
    if (lang) return lang;
  }
  return fallback;
}

/**
 * Voices per language with defaults filled in. Settings written before
 * languages held one pair for Japanese: {f, m}.
 * @param {any} stored
 * @returns {Record<StudyLanguage, Record<VoiceSlot, string>>}
 */
export function voicesByLanguage(stored) {
  const legacy = typeof stored?.f === 'string' || typeof stored?.m === 'string';
  /** @type {any} */
  const out = {};
  for (const code of STUDY_LANGUAGES) {
    const own = legacy ? (code === 'ja' ? stored : {}) : (stored?.[code] ?? {});
    const valid = (/** @type {string} */ id) => LANGUAGES[code].voices.some((v) => v.id === id);
    out[code] = {
      f: valid(own.f) ? own.f : LANGUAGES[code].defaultVoices.f,
      m: valid(own.m) ? own.m : LANGUAGES[code].defaultVoices.m,
    };
  }
  return out;
}

/**
 * Whether Settings offers "Pronunciation in katakana": for learners who read
 * Japanese and study another language, so not when Japanese is studied.
 * @param {StudyLanguage} studyLanguage
 */
export const offersKatakana = (studyLanguage) => studyLanguage !== 'ja';
