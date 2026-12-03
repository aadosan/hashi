import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createMediaStore } from '../../src/storage/media-store.js';

let n = 0;
const bytes = (/** @type {number[]} */ ...b) => new Uint8Array(b);

/** Number of stored file blobs (not names). @param {string} db */
function fileCount(db) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(db);
    req.onsuccess = () => {
      const c = req.result.transaction('files').objectStore('files').count();
      c.onsuccess = () => {
        req.result.close();
        resolve(c.result);
      };
      c.onerror = () => reject(c.error);
    };
    req.onerror = () => reject(req.error);
  });
}

describe('media store', () => {
  it('deletes a file no name points to after the name gets new content', async () => {
    const db = `media-${n++}`;
    const media = await createMediaStore(db);
    await media.putMany([
      { name: 'tts-a.mp3', sha1: 'old', data: bytes(1) },
      { name: 'shared-1.mp3', sha1: 'same', data: bytes(2) },
      { name: 'shared-2.mp3', sha1: 'same', data: bytes(2) },
    ]);
    expect(await fileCount(db)).toBe(2);

    // re-recorded word: the old clip goes
    await media.putMany([{ name: 'tts-a.mp3', sha1: 'new', data: bytes(3) }]);
    expect(await media.read('tts-a.mp3')).toEqual(bytes(3));
    expect(await fileCount(db)).toBe(2);

    // a file another name still uses stays
    await media.putMany([{ name: 'shared-1.mp3', sha1: 'other', data: bytes(4) }]);
    expect(await media.read('shared-2.mp3')).toEqual(bytes(2));
    expect(await fileCount(db)).toBe(3);
    media.close();
  });

  it('does not block a newer version opened elsewhere', async () => {
    const db = `media-${n++}`;
    const media = await createMediaStore(db);
    const opened = await new Promise((resolve, reject) => {
      const req = indexedDB.open(db, 99);
      req.onsuccess = () => {
        req.result.close();
        resolve(true);
      };
      req.onblocked = () => resolve(false);
      req.onerror = () => reject(req.error);
    });
    expect(opened).toBe(true);
    media.close();
  });

  it('drops the files left behind by version 1 when it upgrades', async () => {
    const db = `media-${n++}`;
    // a version 1 database: one name, its file and an orphan file
    await new Promise((resolve, reject) => {
      const req = indexedDB.open(db, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('files', { keyPath: 'sha1' }).put({ sha1: 'used', blob: new Blob() });
        req.transaction?.objectStore('files').put({ sha1: 'orphan', blob: new Blob() });
        d.createObjectStore('names', { keyPath: 'name' }).put({ name: 'a.mp3', sha1: 'used' });
      };
      req.onsuccess = () => {
        req.result.close();
        resolve(undefined);
      };
      req.onerror = () => reject(req.error);
    });
    const media = await createMediaStore(db);
    media.close();
    expect(await fileCount(db)).toBe(1);
  });
});
