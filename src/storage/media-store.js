/**
 * Local media store (SPEC §9.2): media files live in IndexedDB on this device only,
 * keyed by sha1, with a name -> sha1 index. Notes keep plain filenames in their
 * HTML ([sound:x.mp3], <img src="x.png">), so moving to cloud storage later needs
 * no schema change.
 */

const DB_NAME = 'hashi-media';
// 2: names indexed by sha1, so a file no name points to any more can be deleted
const DB_VERSION = 2;

/** @type {Record<string, string>} */
const MIME = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'video/webm',
  mp4: 'video/mp4',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

/** @param {string} name */
export function mimeFor(name) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? 'application/octet-stream';
}

/**
 * @template T
 * @param {IDBRequest<T>} req
 * @returns {Promise<T>}
 */
const promisify = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/**
 * @typedef {object} MediaStore
 * @property {(items: {name: string, sha1: string, data: Uint8Array}[]) => Promise<void>} putMany
 * @property {(name: string) => Promise<string | null>} urlFor   object URL for a filename, or null
 * @property {(name: string) => Promise<Uint8Array | null>} read  file bytes (export), or null
 * @property {() => Promise<number>} count
 * @property {() => Promise<void>} clear
 * @property {() => void} close
 */

/**
 * @param {string} [name]
 * @returns {Promise<MediaStore>}
 */
export async function createMediaStore(name = DB_NAME) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const d = req.result;
      const files = d.objectStoreNames.contains('files')
        ? /** @type {IDBTransaction} */ (req.transaction).objectStore('files')
        : d.createObjectStore('files', { keyPath: 'sha1' });
      const names = d.objectStoreNames.contains('names')
        ? /** @type {IDBTransaction} */ (req.transaction).objectStore('names')
        : d.createObjectStore('names', { keyPath: 'name' });
      if (!names.indexNames.contains('sha1')) names.createIndex('sha1', 'sha1');
      // version 1 kept the old file of every re-recorded word: drop those once
      if (e.oldVersion === 1) {
        const cursor = files.openKeyCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c) return;
          const sha1 = /** @type {string} */ (c.key);
          const users = names.index('sha1').count(sha1);
          users.onsuccess = () => {
            if (users.result === 0) files.delete(sha1);
          };
          c.continue();
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  /** @type {IDBDatabase} */
  const idb = /** @type {any} */ (db);
  // a newer version opened in another tab or window waits until this connection
  // closes; close it so that one can start (this tab reloads with the new version)
  idb.onversionchange = () => idb.close();
  /** @type {Map<string, string>} */
  const urls = new Map();

  return {
    async putMany(items) {
      if (!items.length) return;
      const t = idb.transaction(['files', 'names'], 'readwrite');
      const done = new Promise((resolve, reject) => {
        t.oncomplete = () => resolve(undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
      const files = t.objectStore('files');
      const names = t.objectStore('names');
      for (const it of items) {
        const type = mimeFor(it.name);
        // a name given new content (a re-recorded word) leaves its old file behind;
        // delete it once no name points to it (requests run in order)
        const before = names.get(it.name);
        before.onsuccess = () => {
          const old = before.result?.sha1;
          if (!old || old === it.sha1) return;
          const users = names.index('sha1').count(old);
          users.onsuccess = () => {
            if (users.result === 0) files.delete(old);
          };
        };
        files.put({
          sha1: it.sha1,
          type,
          size: it.data.length,
          blob: new Blob([/** @type {BlobPart} */ (it.data)], { type }),
        });
        names.put({ name: it.name, sha1: it.sha1 });
        const old = urls.get(it.name);
        if (old) {
          URL.revokeObjectURL(old);
          urls.delete(it.name);
        }
      }
      await done;
    },

    async urlFor(filename) {
      const cached = urls.get(filename);
      if (cached) return cached;
      const t = idb.transaction(['files', 'names'], 'readonly');
      const ref = await promisify(t.objectStore('names').get(filename));
      if (!ref) return null;
      const file = await promisify(t.objectStore('files').get(ref.sha1));
      if (!file) return null;
      const url = URL.createObjectURL(file.blob);
      urls.set(filename, url);
      return url;
    },

    async read(filename) {
      const t = idb.transaction(['files', 'names'], 'readonly');
      const ref = await promisify(t.objectStore('names').get(filename));
      if (!ref) return null;
      const file = await promisify(t.objectStore('files').get(ref.sha1));
      if (!file) return null;
      return new Uint8Array(await file.blob.arrayBuffer());
    },

    async count() {
      return promisify(idb.transaction('names', 'readonly').objectStore('names').count());
    },

    async clear() {
      const t = idb.transaction(['files', 'names'], 'readwrite');
      t.objectStore('files').clear();
      t.objectStore('names').clear();
      await new Promise((resolve, reject) => {
        t.oncomplete = () => resolve(undefined);
        t.onerror = () => reject(t.error);
      });
      for (const u of urls.values()) URL.revokeObjectURL(u);
      urls.clear();
    },

    close() {
      idb.close();
    },
  };
}

/**
 * Hex sha1 of bytes (Web Crypto, works in workers and Node 20+).
 * @param {Uint8Array} data
 */
export async function sha1Hex(data) {
  const digest = await crypto.subtle.digest('SHA-1', /** @type {BufferSource} */ (data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
