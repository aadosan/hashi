import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createMediaStore, sha1Hex } from '../../src/storage/media-store.js';
import { createCollection } from '../../src/services/collection.js';
import { createStudySession } from '../../src/services/study.js';
import { importApkg, BATCH_SIZE } from '../../src/services/import.js';
import { readPackage } from '../../src/core/apkg/read.js';
import { buildPackage, sampleSpec, getSql } from '../helpers/apkg-builder.js';

let n = 0;
const NOW = 1_765_000_000_000;

/** Same contract as the worker, run in-process. */
async function parseInProcess(bytes, onProgress, onMedia) {
  const pkg = await readPackage(new Uint8Array(bytes), {
    SQL: await getSql(),
    onProgress: (step, f) => onProgress({ phase: 'parse', fraction: f, detail: step }),
  });
  const items = [];
  for (const m of pkg.media) {
    const data = await pkg.readMedia(m.index);
    if (data) items.push({ name: m.name, sha1: await sha1Hex(data), data });
  }
  const mediaDone = onMedia(items, items.length, items.length);
  return { pkg, mediaDone };
}

async function setup() {
  const col = await createCollection(await createIdbStorage(`imp-${n}`), { now: () => NOW });
  const media = await createMediaStore(`imp-media-${n++}`);
  return { col, media };
}

const opts = { updatePolicy: /** @type {const} */ ('ifNewer'), importScheduling: true };

describe('importApkg', () => {
  it('imports a Latest package into the collection with media, then re-imports idempotently', async () => {
    const { col, media } = await setup();
    const bytes = await buildPackage(sampleSpec(), 3);
    const phases = new Set();
    const summary = await importApkg(
      col,
      media,
      bytes.slice().buffer,
      opts,
      (p) => phases.add(p.phase),
      { parse: parseInProcess },
    );
    expect(summary.notes.added).toBe(4);
    expect(summary.cards.added).toBe(5);
    expect([...phases].sort()).toEqual(['media', 'parse', 'plan', 'write']);

    const snap = await col.snapshot();
    expect(snap.notes).toHaveLength(4);
    expect(snap.cards).toHaveLength(5);
    expect(snap.decks.map((d) => d.name).sort()).toEqual(['Default', 'Lang', 'Lang::JP']);
    expect(await media.count()).toBe(2);
    // the unused built-in Basic and Cloze are replaced by the imported ones (Anki ids, same names)
    expect(snap.noteTypes.map((t) => t.name).sort()).toEqual([
      'Basic',
      'Basic (and reversed card)',
      'Basic (type in the answer)',
      'Cloze',
    ]);
    expect(snap.noteTypes.find((t) => t.name === 'Basic')?.id).toBe(1001);

    const again = await importApkg(
      col,
      media,
      (await buildPackage(sampleSpec(), 3)).slice().buffer,
      opts,
      () => {},
      { parse: parseInProcess },
    );
    expect(again.notes).toEqual({ added: 0, updated: 0, skipped: 4 });
    expect((await col.snapshot()).cards).toHaveLength(5);
  });

  it('imported cards can be studied (review and new card in Lang::JP)', async () => {
    const { col, media } = await setup();
    await importApkg(
      col,
      media,
      (await buildPackage(sampleSpec(), 2)).slice().buffer,
      opts,
      () => {},
      { parse: parseInProcess },
    );
    const jp = (await col.listDecks()).find((d) => d.name === 'Lang::JP');
    const session = await createStudySession(col, /** @type {any} */ (jp).id);
    const cur = await session.current();
    // Anki's Intersperser with one review and one new card shows the review first
    expect(cur.card?.id).toBe(6002);
    expect(cur.counts).toMatchObject({ new: 1, review: 1 });
  });

  it('writes in batches of at most 500 operations', async () => {
    const { col, media } = await setup();
    const spec = sampleSpec();
    spec.notes = Array.from({ length: 700 }, (_, i) => ({
      id: 9000 + i,
      guid: `bulk-${i}`,
      mid: 1001,
      mod: 1,
      fields: [`q${i}`, `a${i}`],
    }));
    spec.cards = spec.notes.map((note, i) => ({
      id: 19000 + i,
      nid: note.id,
      did: 2001,
      type: 0,
      queue: 0,
      due: i,
    }));
    spec.revlog = [];
    const sizes = [];
    const write = col.storage.write.bind(col.storage);
    col.storage.write = async (ops) => {
      sizes.push(ops.length);
      return write(ops);
    };
    await importApkg(col, media, (await buildPackage(spec, 3)).slice().buffer, opts, () => {}, {
      parse: parseInProcess,
    });
    expect(Math.max(...sizes)).toBeLessThanOrEqual(BATCH_SIZE);
    expect((await col.snapshot()).cards).toHaveLength(700);
  });
});

describe('import write budget', () => {
  it('pauses at the daily budget, saves a checkpoint and resumes later', async () => {
    const { createCheckpointStore } = await import('../../src/storage/checkpoint-store.js');
    const { resumeImport } = await import('../../src/services/import.js');
    const { col, media } = await setup();
    await col.updateSettings({ importWriteBudget: 6 });
    let writes = 0;
    const write = col.storage.write.bind(col.storage);
    // emulate the Firestore write counter on the IndexedDB storage
    col.storage.write = async (ops) => {
      writes += ops.length;
      return write(ops);
    };
    /** @type {any} */ (col.storage).writesToday = () => writes;
    const checkpoints = await createCheckpointStore(`cp-${n}`);
    const result = await importApkg(
      col,
      media,
      (await buildPackage(sampleSpec(), 3)).slice().buffer,
      opts,
      () => {},
      {
        parse: parseInProcess,
        checkpoints,
        fileName: 'sample.apkg',
      },
    );
    expect(result.paused).toBeDefined();
    expect(writes).toBe(6);
    expect((await checkpoints.get())?.ops.length).toBe(
      /** @type {any} */ (result.paused).remaining,
    );
    // next day: counter resets
    writes = 0;
    await col.updateSettings({ importWriteBudget: 15000 });
    writes = 0;
    const resumed = await resumeImport(col, checkpoints, () => {});
    expect(resumed?.paused).toBeUndefined();
    expect(await checkpoints.get()).toBeUndefined();
    expect((await col.snapshot()).cards).toHaveLength(5);
  });
});
