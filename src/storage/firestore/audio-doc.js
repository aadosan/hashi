/**
 * Pronunciation audio made by Azure AI Speech (services/tts.js), one document
 * per spoken text and button: users/{uid}/audio/{id} with the MP3 as Firestore
 * bytes. Not a synced collection: a device reads a document only when its
 * speaker is pressed and keeps the file in its local media store, so the pull of
 * changes stays small. A document holds at most 1 MiB.
 *
 * Every write carries updatedAt for the last-write-wins rule (firestore.rules).
 * Documents from Gemini TTS (TTS version 1: field `wav`, model gemini-*) are
 * removed by removeGemini().
 */
import {
  Bytes,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';

/** Room left for the other fields under Firestore's 1 MiB document limit. */
export const MAX_AUDIO_BYTES = 1_000_000;

/**
 * @typedef {object} AudioMeta
 * @property {string} text
 * @property {string} reading
 * @property {string} model
 * @property {string} voice
 */

/**
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} uid
 * @param {{now?: () => number}} [o]
 */
export function createAudioDoc(db, uid, o = {}) {
  const now = o.now ?? (() => Date.now());
  const ref = (/** @type {string} */ id) => doc(db, 'users', uid, 'audio', id);
  return {
    /**
     * @param {string} id
     * @returns {Promise<Uint8Array | null>}
     */
    async get(id) {
      const snap = await getDoc(ref(id));
      const audio = snap.exists() ? snap.data().audio : null;
      return audio instanceof Bytes ? audio.toUint8Array() : null;
    },
    /**
     * Stores the audio; too large a clip stays on this device only.
     * @param {string} id
     * @param {Uint8Array} audio  MP3
     * @param {AudioMeta} meta
     * @returns {Promise<boolean>} stored
     */
    async put(id, audio, meta) {
      if (audio.length > MAX_AUDIO_BYTES) return false;
      const t = now();
      await setDoc(ref(id), {
        ...meta,
        audio: Bytes.fromUint8Array(audio),
        createdAt: t,
        updatedAt: t,
      });
      return true;
    },
    /**
     * Deletes the recordings made by Gemini TTS.
     * @returns {Promise<number>} how many
     */
    async removeGemini() {
      const snap = await getDocs(
        query(
          collection(db, 'users', uid, 'audio'),
          where('model', '>=', 'gemini'),
          where('model', '<', 'gemini'),
        ),
      );
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
      return snap.size;
    },
  };
}

/** @typedef {ReturnType<typeof createAudioDoc>} AudioDoc */
