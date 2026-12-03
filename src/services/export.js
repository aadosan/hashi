/**
 * .apkg export (SPEC §8): a deck with its subdecks or the whole collection, in
 * the Legacy 2 format, with or without scheduling and media.
 */
import { selectForExport, mediaNames, writePackage } from '../core/apkg/export.js';

/**
 * @typedef {object} ExportOptions
 * @property {number | null} deckId        null = whole collection
 * @property {boolean} includeScheduling
 * @property {boolean} includeMedia
 */

/**
 * @typedef {object} ExportResult
 * @property {Uint8Array} bytes
 * @property {string} fileName
 * @property {{notes: number, cards: number, revlog: number, media: number}} counts
 * @property {string[]} missingMedia   referenced files not stored on this device
 */

/** @param {string} name */
export function exportFileName(name) {
  // characters Windows and iOS do not allow in file names, and control characters
  const safe = [...name.replace(/::/g, ' - ')]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .trim();
  return `${safe || 'collection'}.apkg`;
}

/**
 * @param {import('./collection.js').CollectionService} col
 * @param {{read: (name: string) => Promise<Uint8Array | null>}} media
 * @param {ExportOptions} options
 * @param {{SQL: any, onProgress?: (step: string, fraction: number) => void}} deps
 * @returns {Promise<ExportResult>}
 */
export async function exportApkg(col, media, options, deps) {
  const progress = deps.onProgress ?? (() => {});
  progress('gather', 0);
  const snap = await col.snapshot();
  const settings = await col.getSettings();
  const data = selectForExport(
    {
      decks: snap.decks,
      deckConfigs: snap.configs,
      noteTypes: snap.noteTypes,
      notes: snap.notes,
      cards: snap.cards,
    },
    options.deckId,
  );

  /** @type {{name: string, data: Uint8Array}[]} */
  const files = [];
  /** @type {string[]} */
  const missingMedia = [];
  if (options.includeMedia) {
    progress('media', 0.1);
    for (const name of mediaNames(data.notes, data.noteTypes)) {
      const bytes = await media.read(name);
      if (bytes) files.push({ name, data: bytes });
      else missingMedia.push(name);
    }
  }

  const { bytes, counts } = await writePackage(data, {
    SQL: deps.SQL,
    includeScheduling: options.includeScheduling,
    periods: settings.freezePeriods,
    nowReal: col.now(),
    media: files,
    onProgress: (step, f) => progress(step, 0.2 + f * 0.8),
  });
  const deck = options.deckId === null ? null : snap.decks.find((d) => d.id === options.deckId);
  return {
    bytes,
    fileName: exportFileName(deck?.name ?? 'collection'),
    counts,
    missingMedia,
  };
}
