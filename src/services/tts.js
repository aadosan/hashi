/**
 * Pronunciation (core/ai/tts.js): audio for a word or phrase, made once per
 * speaker button (female / male) by Azure AI Speech through /api/tts and kept.
 * Looked up in order:
 *   1. this device's media store (tts-<id>.mp3), also offline;
 *   2. the account's audio document in Firestore (made on another device);
 *   3. /api/tts, then saved to both.
 * The id is sha-256 of the text, its reading, the button and the TTS version,
 * so the same word on several cards is made once. Assistant answers read aloud
 * are not stored. Errors are AiError codes, as for the assistant.
 */
import { AUDIO_EXT, AUDIO_TYPE, ttsKeySource, voiceSample } from '../core/ai/tts.js';
import { languageOfVoice, voicesByLanguage } from '../core/lang/languages.js';
import { AiError, sha256Hex } from './ai.js';
import { sha1Hex } from '../storage/media-store.js';

/** @typedef {import('../core/ai/tts.js').SpeechItem} SpeechItem */
/** @typedef {import('../core/ai/tts.js').VoiceSlot} VoiceSlot */
/** @typedef {import('../core/lang/languages.js').StudyLanguage} StudyLanguage */

/**
 * @param {{
 *   media: import('../storage/media-store.js').MediaStore,
 *   audioDoc: import('../storage/firestore/audio-doc.js').AudioDoc | null,
 *   getIdToken: (() => Promise<string>) | null,
 *   fetchImpl?: typeof fetch,
 *   endpoint?: string,
 *   isOnline?: () => boolean,
 *   getVoices?: () => Promise<Record<StudyLanguage, Record<VoiceSlot, string>>>,
 * }} deps  getIdToken and audioDoc are null in local-only mode (no account: unavailable)
 */
export function createTtsService(deps) {
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const endpoint = deps.endpoint ?? '/api/tts';
  const isOnline = deps.isOnline ?? (() => navigator.onLine);
  const getVoices = deps.getVoices ?? (async () => voicesByLanguage(null));
  /** The button's voice for the item's language. @param {SpeechItem} item @param {VoiceSlot} slot */
  const voiceFor = async (item, slot) => (await getVoices())[item.lang ?? 'ja'][slot];
  /** Clips made for this session only (voice samples, assistant answers), by voice and text. @type {Map<string, string>} */
  const session = new Map();

  const fileName = async (/** @type {SpeechItem} */ item, /** @type {VoiceSlot} */ slot) =>
    `tts-${await sha256Hex(ttsKeySource(item, slot))}.${AUDIO_EXT}`;
  const idOf = (/** @type {string} */ name) => name.slice(4, -(AUDIO_EXT.length + 1));

  /** @param {string} name @param {Uint8Array} audio */
  async function keepLocally(name, audio) {
    await deps.media.putMany([{ name, sha1: await sha1Hex(audio), data: audio }]);
    return /** @type {string} */ (await deps.media.urlFor(name));
  }

  /** @param {string} name  local file name */
  async function findStored(name) {
    const url = await deps.media.urlFor(name);
    if (url) return url;
    if (!deps.audioDoc || !isOnline()) return null;
    const stored = await deps.audioDoc.get(idOf(name)).catch((e) => {
      console.warn('[tts] read failed', e);
      return null;
    });
    return stored ? keepLocally(name, stored) : null;
  }

  /**
   * @param {SpeechItem} item
   * @param {string} voice
   * @returns {Promise<{audio: Uint8Array, voice: string}>}
   */
  async function generate(item, voice) {
    if (!deps.getIdToken) throw new AiError('auth', 'local mode');
    if (!isOnline()) throw new AiError('offline');
    let token;
    try {
      token = await deps.getIdToken();
    } catch (e) {
      throw new AiError(
        /** @type {any} */ (e)?.code === 'auth/network-request-failed' ? 'offline' : 'auth',
      );
    }
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: item.text, reading: item.reading, voice }),
      });
    } catch {
      throw new AiError('offline');
    }
    if (res.ok && /audio\//.test(res.headers.get('content-type') ?? ''))
      return {
        audio: new Uint8Array(await res.arrayBuffer()),
        voice: res.headers.get('x-tts-voice') ?? voice,
      };
    let code;
    try {
      code = (await res.json())?.error;
    } catch {
      code = undefined;
    }
    if (res.status === 401 || res.status === 403) throw new AiError('auth', code);
    if (code === 'rate_limited' || res.status === 429) throw new AiError('rate_limited');
    if (code === 'timeout') throw new AiError('timeout');
    if (code === 'busy') throw new AiError('busy');
    if (code === 'not_configured') throw new AiError('not_configured');
    if (code === 'key_refused') throw new AiError('key_refused');
    throw new AiError('failed', `${res.status} ${code ?? ''}`.trim());
  }

  /**
   * An object URL of a clip that is not stored, kept for this session.
   * @param {SpeechItem} item
   * @param {string} voice
   */
  async function sessionClip(item, voice) {
    const key = JSON.stringify([voice, item.text, item.reading]);
    const known = session.get(key);
    if (known) return known;
    const { audio } = await generate(item, voice);
    const url = URL.createObjectURL(
      new Blob([/** @type {BlobPart} */ (audio)], { type: AUDIO_TYPE }),
    );
    session.set(key, url);
    return url;
  }

  return {
    available: deps.getIdToken !== null,

    /**
     * Audio already on this device (no network), or null.
     * @param {SpeechItem} item
     * @param {VoiceSlot} slot
     */
    async local(item, slot) {
      return deps.media.urlFor(await fileName(item, slot));
    },

    /**
     * Audio made earlier, on this device or another one (Firestore), without
     * making it. Null when there is none.
     * @param {SpeechItem} item
     * @param {VoiceSlot} slot
     */
    async stored(item, slot) {
      return findStored(await fileName(item, slot));
    },

    /**
     * An object URL of the button's audio; `regenerate` makes it again (a
     * mispronounced word, a new voice) and replaces the stored one.
     * @param {SpeechItem} item
     * @param {VoiceSlot} slot
     * @param {{regenerate?: boolean}} [o]
     * @returns {Promise<{url: string, made: boolean}>}
     */
    async load(item, slot, o = {}) {
      const name = await fileName(item, slot);
      if (!o.regenerate) {
        const url = await findStored(name);
        if (url) return { url, made: false };
      }
      const { audio, voice } = await generate(item, await voiceFor(item, slot));
      const url = await keepLocally(name, audio);
      // offline Firestore holds the write until it is back; nothing waits for it
      deps.audioDoc
        ?.put(idOf(name), audio, { text: item.text, reading: item.reading, model: 'azure', voice })
        .catch((e) => console.warn('[tts] save failed', e));
      return { url, made: true };
    },

    /**
     * An assistant answer read aloud by the female button's voice; not stored.
     * @param {SpeechItem} item
     */
    async speak(item) {
      return sessionClip(item, await voiceFor(item, 'f'));
    },

    /**
     * A short sample of a voice (Settings), kept for this session only.
     * @param {string} voice
     */
    async sample(voice) {
      return sessionClip(voiceSample(languageOfVoice(voice)?.code), voice);
    },

    /**
     * Deletes the Gemini TTS recordings from the account (TTS version 1).
     * @returns {Promise<number>} how many
     */
    async removeGeminiRecordings() {
      if (!deps.audioDoc || !isOnline()) return 0;
      return deps.audioDoc.removeGemini();
    },
  };
}

/** @typedef {ReturnType<typeof createTtsService>} TtsService */
