/**
 * Version of the data this build writes. Every Firestore write carries it as `_v`
 * (storage/firestore/firestore-storage.js); a build that pulls a document with a
 * higher `_v` stops writing until it is reloaded, so an old app (a cached PWA,
 * production behind staging) cannot write its older results over newer ones.
 *
 * Bump it when the same data would be written differently: scheduling (replay,
 * answers, steps, fuzz), the shape of a document, or anything an older build
 * would undo.
 *
 * 1: 2026-10-28, Anki learning steps, seeded fuzz, revlog length on cards (`_rl`)
 * 2: 2026-10-28, study languages: Settings.ttsVoices per language, Deck.language
 * 3: 2026-11-06, every write carries `_at` (server time), required by the rules on
 *    versioned documents, so a build older than v1 can no longer merge into cards
 */
export const DATA_VERSION = 3;
