import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { strings as en } from '../../src/strings/en.js';
import { strings as pl } from '../../src/strings/pl.js';
import { strings as ja } from '../../src/strings/ja.js';

const read = (/** @type {string} */ p) =>
  readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('app name', () => {
  it("storage names are Hashi's", () => {
    for (const p of [
      'src/storage/idb/idb-storage.js',
      'src/storage/media-store.js',
      'src/storage/checkpoint-store.js',
      'src/services/pron.js',
      'src/workers/pron.worker.js',
    ])
      expect(read(p)).not.toMatch(/'anki-(pwa|pron)/);
  });

  it('strings name the app Hashi', () => {
    for (const s of [en, pl, ja]) expect(s.reminders.notifyTitle).toMatch(/^Hashi/);
    expect(read('vite.config.js')).toMatch(/name: 'Hashi'/);
    expect(read('index.html')).toMatch(/<title>Hashi/);
  });
});
