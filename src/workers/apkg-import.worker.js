/**
 * Parses an .apkg off the main thread (SPEC §7.2) and streams media back in chunks.
 *
 * Protocol:
 *   in:  {type: 'parse', bytes: ArrayBuffer}
 *   out: {type: 'progress', step, fraction}
 *        {type: 'parsed', pkg}                   (pkg without readMedia)
 *        {type: 'media', items: [{name, sha1, data}], done, total}
 *        {type: 'error', message}
 */
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { readPackage } from '../core/apkg/read.js';
import { sha1Hex } from '../storage/media-store.js';

const MEDIA_CHUNK = 40;

/** @param {any} msg @param {Transferable[]} [transfer] */
const post = (msg, transfer = []) => /** @type {any} */ (self).postMessage(msg, transfer);

self.addEventListener('message', async (e) => {
  const msg = /** @type {MessageEvent} */ (e).data;
  if (msg?.type !== 'parse') return;
  try {
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const pkg = await readPackage(new Uint8Array(msg.bytes), {
      SQL,
      onProgress: (step, fraction) => post({ type: 'progress', step, fraction }),
    });
    const { readMedia, ...data } = pkg;
    post({ type: 'parsed', pkg: data });

    const total = pkg.media.length;
    for (let i = 0; i < total; i += MEDIA_CHUNK) {
      /** @type {{name: string, sha1: string, data: Uint8Array}[]} */
      const items = [];
      for (const m of pkg.media.slice(i, i + MEDIA_CHUNK)) {
        const view = await readMedia(m.index);
        if (!view) continue;
        // own buffer per file: views may share one buffer, which cannot be transferred twice
        const bytes = view.slice();
        items.push({ name: m.name, sha1: await sha1Hex(bytes), data: bytes });
      }
      post(
        { type: 'media', items, done: Math.min(total, i + MEDIA_CHUNK), total },
        items.map((x) => /** @type {Transferable} */ (x.data.buffer)),
      );
    }
    post({ type: 'media', items: [], done: total, total, finished: true });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
