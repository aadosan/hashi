/**
 * Pronunciation with Azure AI Speech: what is read aloud from a card (or from
 * an assistant answer), the SSML sent to Azure and the voices offered. Shared
 * by the client (services/tts.js) and the function (netlify/functions/tts.mjs).
 * Pure.
 *
 * Azure text to speech REST: POST https://{region}.tts.speech.microsoft.com/cognitiveservices/v1
 * with an SSML body and X-Microsoft-OutputFormat; the answer is the audio file.
 * https://learn.microsoft.com/azure/ai-services/speech-service/rest-text-to-speech
 */
import { fieldText } from './context.js';
import { kana, kanji } from '../template/filters.js';
import { LANGUAGES, languageOfVoice } from '../lang/languages.js';

/** @typedef {import('../lang/languages.js').StudyLanguage} StudyLanguage */

/**
 * @typedef {object} SpeechItem
 * @property {string} text     as written (Japanese with kanji and kana)
 * @property {string} reading  Japanese: kana reading, '' when the text is kana already or
 *                             unknown; '' in other languages
 * @property {StudyLanguage} [lang]  absent: Japanese (items made before languages)
 */

/** The two speaker buttons: female (pink) and male (blue). @typedef {'f' | 'm'} VoiceSlot */

/** Bumped when the SSML changes, so stored audio is made again (1 was Gemini TTS). */
export const TTS_VERSION = 2;
/** Longest card text read by a speaker button. */
export const MAX_SPEECH_CHARS = 300;
/** Longest text sent to /api/tts (an assistant answer read aloud). */
export const MAX_TTS_REQUEST_CHARS = 1000;
/** Small MP3: a word is a few KB in Firestore. */
export const AZURE_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
export const AUDIO_EXT = 'mp3';
export const AUDIO_TYPE = 'audio/mpeg';

/**
 * Neural voices of every study language (core/lang/languages.js), offered in
 * Settings per language and button. The voice is not part of the stored audio's
 * id: changing it keeps the recordings made so far, and "again" makes a word
 * anew in the chosen voice.
 */
export const AZURE_VOICES = Object.values(LANGUAGES).flatMap((l) => l.voices);
/** @type {Record<VoiceSlot, string>} */
export const DEFAULT_VOICES = { ...LANGUAGES.ja.defaultVoices };
/**
 * Said by the voice samples in Settings.
 * @param {StudyLanguage} [lang]
 * @returns {SpeechItem}
 */
export const voiceSample = (lang = 'ja') => ({
  text: LANGUAGES[lang].sample,
  reading: '',
  ...(lang === 'ja' ? {} : { lang }),
});
export const VOICE_SAMPLE = voiceSample('ja');

/** @param {string} id */
export const voiceName = (id) => AZURE_VOICES.find((v) => v.id === id)?.name ?? id;

const JAPANESE_RE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const KANJI_RE = /\p{Script=Han}/u;
const KANA_ONLY_RE = /^[\p{Script=Hiragana}\p{Script=Katakana}ー・\s、。！？!?]+$/u;
const TEXT_FIELD_RE = /^(japanese|expression|word|vocab(ulary)?|front|jp|日本語|単語|表現)$/i;
const READING_FIELD_RE = /^(reading|kana|furigana|yomi|hiragana|読み|よみ|読み方)$/i;
// Anki ruby syntax: 日本[にほん]
const RUBY_RE = /\[[^\]]*\]/;
const LATIN_RE = /\p{Script=Latin}/u;
// the word field of a card in a language written in Latin script
const LATIN_TEXT_FIELD_RE =
  /^(word|front|term|expression|phrase|sentence|polish|english|polski|angielski|słowo|wyraz|zwrot|単語|表現|ポーランド語|英語)$/i;

/**
 * Text or reading as the voice should hear it: without notes in brackets
 * ("りょこう (する)", the dictionary and te-forms in "見えます（見える）［見えて］")
 * or stray brackets ("りょこう("). Unchanged when only a note is there.
 * @param {string} v
 */
function withoutNotes(v) {
  const out = v
    .replace(/[(（][^)）]*[)）]/g, '')
    .replace(/［[^］]*］/g, '')
    .replace(/[()（）［］]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return out || v.replace(/\s+/g, ' ').trim();
}

/**
 * What the speaker reads for a note. Japanese: the Japanese field (by name, else
 * the first field with Japanese in it) and its reading (a Reading field, or the
 * ruby syntax in the text). Other languages: the word field (by name, else the
 * first field in Latin script without Japanese), notes in brackets left out.
 * Null when the note has nothing in the language.
 * @param {string[]} fieldNames
 * @param {string[]} fieldValues  HTML
 * @param {StudyLanguage} [lang]
 * @returns {SpeechItem | null}
 */
export function speechItem(fieldNames, fieldValues, lang = 'ja') {
  const plain = fieldNames.map((_, i) => fieldText(fieldValues[i] ?? ''));
  if (lang !== 'ja') {
    const isLatin = (/** @type {string} */ v) => LATIN_RE.test(v) && !JAPANESE_RE.test(v);
    let k = fieldNames.findIndex((n, j) => LATIN_TEXT_FIELD_RE.test(n.trim()) && isLatin(plain[j]));
    if (k < 0) k = plain.findIndex(isLatin);
    if (k < 0) return null;
    const text = withoutNotes(plain[k]).slice(0, MAX_SPEECH_CHARS);
    return text ? { text, reading: '', lang } : null;
  }
  const isJapanese = (/** @type {string} */ v) => v !== '' && JAPANESE_RE.test(v);
  let i = fieldNames.findIndex((n, k) => TEXT_FIELD_RE.test(n.trim()) && isJapanese(plain[k]));
  if (i < 0) i = plain.findIndex(isJapanese);
  if (i < 0) return null;
  const raw = plain[i];
  const text = withoutNotes(kanji(raw)).slice(0, MAX_SPEECH_CHARS);
  if (!text) return null;
  const r = fieldNames.findIndex((n, k) => k !== i && READING_FIELD_RE.test(n.trim()));
  let reading = r >= 0 ? withoutNotes(plain[r]) : '';
  if (!reading && RUBY_RE.test(raw)) reading = withoutNotes(kana(raw));
  // only a kana reading helps; a text without kanji needs none
  if (!KANJI_RE.test(text) || !isJapanese(reading) || KANJI_RE.test(reading)) reading = '';
  return { text, reading: reading.slice(0, MAX_SPEECH_CHARS) };
}

// a run of Japanese with the punctuation, digits and spaces inside it
const JAPANESE_RUN_RE =
  /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー々〆〇][\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー々〆〇・、。「」『』！？!?〜～0-9０-９\s]*/gu;

const PUNCT_RE = /[\s、。・「」『』！？!?〜～]/gu;

/**
 * Katakana as hiragana (テスト -> てすと), for comparing a line with its reading.
 * @param {string} s
 */
const hiragana = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * Whether a kana line reads a line with kanji: the kana of that line appear in
 * it in the same order.
 * @param {string} kanaLine
 * @param {string} line
 */
function isReadingOf(kanaLine, line) {
  if (!KANJI_RE.test(line)) return false;
  const reading = hiragana(kanaLine.replace(PUNCT_RE, ''));
  let at = 0;
  for (const ch of hiragana(line.replace(PUNCT_RE, ''))) {
    if (KANJI_RE.test(ch) || /[々〆〇]/u.test(ch)) continue;
    at = reading.indexOf(ch, at);
    if (at < 0) return false;
    at++;
  }
  return true;
}

// a run of Latin-script words with the punctuation, digits and spaces inside it
const LATIN_RUN_RE = /\p{Script=Latin}[\p{Script=Latin}\p{M}0-9'’\-\s,.;:!?]*/gu;

/**
 * Text in a Latin-script study language to be read aloud. Next to explanations
 * in Japanese it is the Latin runs of every line; without Japanese the words
 * cannot be told from the explanation, so only a selection is read, whole.
 * @param {string} markdown
 * @param {StudyLanguage} lang
 * @param {boolean} selected
 * @returns {SpeechItem | null}
 */
function latinSpeech(markdown, lang, selected) {
  const plain = markdown.replace(/[*_`~#>|]/g, '');
  /** @type {string[]} */
  let parts;
  if (JAPANESE_RE.test(plain))
    parts = plain
      .split('\n')
      .flatMap((l) => l.match(LATIN_RUN_RE) ?? [])
      .map((r) => r.trim().replace(/[,;:]$/, ''))
      .filter((r) => (r.match(/\p{Script=Latin}/gu) ?? []).length >= 2);
  else if (selected) parts = [plain.replace(/\s+/g, ' ').trim()];
  else return null;
  let text = '';
  for (const p of parts) {
    const said = /[.!?]$/.test(p) ? p : `${p}.`;
    if (text.length + said.length + 1 > MAX_TTS_REQUEST_CHARS) break;
    text += (text ? ' ' : '') + said;
  }
  return text ? { text, reading: '', lang } : null;
}

/**
 * The study-language text of an assistant answer, to be read aloud. Japanese:
 * per line its Japanese runs (romaji, translations and markdown left out; ruby
 * syntax as kanji). A kana line right after a line with kanji that holds that
 * line's kana in order is its reading and is skipped, as are readings in
 * brackets. Other languages: latinSpeech. Null when there is nothing to read.
 * @param {string} markdown
 * @param {StudyLanguage} [lang]
 * @param {{selected?: boolean}} [o]  the text is the user's selection
 * @returns {SpeechItem | null}
 */
export function answerSpeech(markdown, lang = 'ja', o = {}) {
  if (lang !== 'ja') return latinSpeech(markdown, lang, !!o.selected);
  /** @type {string[]} */
  const lines = [];
  let prev = '';
  for (const raw of markdown.split('\n')) {
    // markdown emphasis inside a sentence (**いつごろ**) must not split it
    const line = kanji(raw)
      .replace(/[*_`~]/g, '')
      .replace(/[(（][^)）]*[)）]/g, ' ');
    const runs = (line.match(JAPANESE_RUN_RE) ?? []).map((s) => s.trim()).filter(Boolean);
    if (!runs.length) continue;
    const said = runs.join('、');
    if (KANA_ONLY_RE.test(said) && isReadingOf(said, prev)) {
      prev = '';
      continue;
    }
    prev = said;
    lines.push(/[。！？!?]$/.test(said) ? said : `${said}。`);
  }
  if (!lines.length) return null;
  let text = '';
  for (const l of lines) {
    if (text.length + l.length > MAX_TTS_REQUEST_CHARS) break;
    text += l;
  }
  return text ? { text, reading: '' } : null;
}

/**
 * The string hashed into the stored audio's id. The slot (not the voice) is in
 * it: each button keeps its own recording, and a new voice for a button keeps
 * the old recordings until ↻.
 * @param {SpeechItem} item
 * @param {VoiceSlot} slot
 */
export function ttsKeySource(item, slot) {
  const key = [`tts@${TTS_VERSION}`, slot, item.text, item.reading];
  // Japanese keeps the ids from before languages
  if (item.lang && item.lang !== 'ja') key.push(item.lang);
  return JSON.stringify(key);
}

/**
 * Validates a request body from the client.
 * @param {any} body
 * @returns {{ok: true, item: SpeechItem, voice: string} | {ok: false, error: string}}
 */
export function parseTtsRequest(body) {
  const voice = AZURE_VOICES.some((v) => v.id === body?.voice) ? body.voice : DEFAULT_VOICES.f;
  const lang = languageOfVoice(voice)?.code ?? 'ja';
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  const reading = lang === 'ja' && typeof body?.reading === 'string' ? body.reading.trim() : '';
  if (!text || !(lang === 'ja' ? JAPANESE_RE : /\p{L}/u).test(text))
    return { ok: false, error: 'text' };
  if (text.length > MAX_TTS_REQUEST_CHARS || reading.length > MAX_SPEECH_CHARS)
    return { ok: false, error: 'too_long' };
  return { ok: true, item: { text, reading, ...(lang === 'ja' ? {} : { lang }) }, voice };
}

/** @param {string} s */
const xml = (s) =>
  s.replace(
    /[<>&"']/g,
    (c) =>
      /** @type {Record<string, string>} */ ({
        '<': '&lt;',
        '>': '&gt;',
        '&': '&amp;',
        '"': '&quot;',
        "'": '&apos;',
      })[c],
  );

/**
 * SSML for Azure. The reading is given as a <sub> alias, so a kanji with
 * several readings is said the way the card teaches it (生 as なま, not いき).
 * A little slower than normal, for a learner.
 * @param {SpeechItem} item
 * @param {string} voice  Azure voice name
 */
export function ttsSsml(item, voice) {
  const said = item.reading
    ? `<sub alias="${xml(item.reading)}">${xml(item.text)}</sub>`
    : xml(item.text);
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${languageOfVoice(voice)?.locale ?? 'ja-JP'}">` +
    `<voice name="${xml(voice)}"><prosody rate="-10%">${said}</prosody></voice></speak>`
  );
}

/**
 * A WAV file around 16-bit mono PCM (the silent clip that unlocks audio on iOS).
 * @param {Uint8Array} pcm
 * @param {number} rate
 */
export function pcmToWav(pcm, rate) {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const ascii = (/** @type {number} */ at, /** @type {string} */ s) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
