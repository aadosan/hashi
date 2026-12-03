import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createMediaStore, sha1Hex } from '../../src/storage/media-store.js';
import { createCollection } from '../../src/services/collection.js';
import { importApkg } from '../../src/services/import.js';
import { exportApkg, exportFileName } from '../../src/services/export.js';
import { readPackage } from '../../src/core/apkg/read.js';
import { cardRow, deckJson, stepsToMinutes } from '../../src/core/apkg/export.js';
import { buildPackage, sampleSpec, getSql } from '../helpers/apkg-builder.js';
import { makeCard, config, DAY } from '../core/sched/helpers.js';
import { dayNumber } from '../../src/core/sched/day.js';

let n = 0;
const NOW = 1_765_000_000_000;

/** Same contract as the import worker, run in-process. */
async function parseInProcess(bytes, onProgress, onMedia) {
  const pkg = await readPackage(new Uint8Array(bytes), { SQL: await getSql() });
  const items = [];
  for (const m of pkg.media) {
    const data = await pkg.readMedia(m.index);
    if (data) items.push({ name: m.name, sha1: await sha1Hex(data), data });
  }
  return { pkg, mediaDone: onMedia(items, items.length, items.length) };
}

async function setup() {
  const col = await createCollection(await createIdbStorage(`exp-${n}`), { now: () => NOW });
  const media = await createMediaStore(`exp-media-${n++}`);
  return { col, media };
}

const opts = { updatePolicy: /** @type {const} */ ('ifNewer'), importScheduling: true };

/** @param {Uint8Array} bytes */
async function importInto(bytes) {
  const s = await setup();
  await importApkg(s.col, s.media, bytes.slice().buffer, opts, () => {}, {
    parse: parseInProcess,
  });
  return s;
}

/** Comparable view of a collection. @param {Awaited<ReturnType<typeof setup>>['col']} col */
async function view(col) {
  const snap = await col.snapshot();
  const ntName = new Map(snap.noteTypes.map((nt) => [nt.id, nt.name]));
  return {
    notes: snap.notes
      .map((x) => ({
        guid: x.guid,
        type: ntName.get(x.noteTypeId),
        fields: x.fields,
        tags: x.tags,
      }))
      .sort((a, b) => a.guid.localeCompare(b.guid)),
    noteTypes: snap.noteTypes
      .filter((nt) => snap.notes.some((x) => x.noteTypeId === nt.id))
      .map((nt) => ({
        name: nt.name,
        kind: nt.kind,
        fields: nt.fields.map((f) => f.name),
        templates: nt.templates,
        css: nt.css,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    cards: snap.cards
      .map((c) => ({
        id: c.id,
        state: c.state,
        // reviews are due by day in Anki; learning cards keep their time
        due: c.state === 2 ? dayNumber(c.due) : c.state === 0 ? c.position : c.due,
        stability: c.state === 0 ? 0 : Number(c.stability.toFixed(3)),
        difficulty: c.state === 0 ? 0 : Number(c.difficulty.toFixed(2)),
        reps: c.reps,
        lapses: c.lapses,
        suspended: c.suspended,
        revlog: c.revlog.map((e) => [e.t, e.rating, e.type]),
      }))
      .sort((a, b) => a.id - b.id),
  };
}

describe('exportApkg (Legacy 2)', () => {
  it('round-trips notes, note types, scheduling and media', async () => {
    const first = await importInto(await buildPackage(sampleSpec(), 3));
    const out = await exportApkg(
      first.col,
      first.media,
      { deckId: null, includeScheduling: true, includeMedia: true },
      { SQL: await getSql() },
    );
    expect(out.fileName).toBe('collection.apkg');
    const pkg = await readPackage(out.bytes, { SQL: await getSql() });
    expect(pkg.version).toBe(2);
    expect(pkg.media.map((m) => m.name).sort()).toEqual(['dog.mp3', 'dog.png']);
    expect(out.missingMedia).toEqual([]);

    const second = await importInto(out.bytes);
    expect(await view(second.col)).toEqual(await view(first.col));
    expect(await second.media.count()).toBe(2);
  });

  it("keeps a card's wait through Anki custom data and back", async () => {
    const first = await importInto(await buildPackage(sampleSpec(), 3));
    const cards = (await first.col.snapshot()).cards;
    const fresh = cards.find((c) => c.state === 0);
    const pair = cards.find((c) => c.id !== fresh?.id);
    expect(fresh && pair).toBeTruthy();
    await first.col.storage.write([
      {
        type: 'put',
        collection: 'cards',
        doc: { ...fresh, waitFor: { card: /** @type {any} */ (pair).id, days: 9 } },
      },
    ]);
    const out = await exportApkg(
      first.col,
      first.media,
      { deckId: null, includeScheduling: true, includeMedia: false },
      { SQL: await getSql() },
    );
    // Anki sees it only as custom data
    const pkg = await readPackage(out.bytes, { SQL: await getSql() });
    const row = pkg.cards.find((c) => c.id === fresh?.id);
    expect(JSON.parse(JSON.parse(/** @type {any} */ (row).data).cd)).toMatchObject({
      wfc: pair?.id,
      wfd: 9,
    });
    const second = await importInto(out.bytes);
    const back = (await second.col.snapshot()).cards.find((c) => c.id === fresh?.id);
    expect(back?.waitFor).toEqual({ card: pair?.id, days: 9 });
    // a card without a wait carries none
    expect((await second.col.snapshot()).cards.filter((c) => c.waitFor)).toHaveLength(1);
  });

  it('exports one deck with its subdecks only', async () => {
    const first = await importInto(await buildPackage(sampleSpec(), 3));
    const lang = (await first.col.listDecks()).find((d) => d.name === 'Lang');
    const out = await exportApkg(
      first.col,
      first.media,
      { deckId: /** @type {any} */ (lang).id, includeScheduling: true, includeMedia: false },
      { SQL: await getSql() },
    );
    expect(out.fileName).toBe('Lang.apkg');
    const pkg = await readPackage(out.bytes, { SQL: await getSql() });
    expect(pkg.decks.map((d) => d.name).sort()).toEqual(['Default', 'Lang', 'Lang::JP']);
    expect(pkg.cards.every((c) => c.did !== 1)).toBe(true);
    expect(pkg.media).toEqual([]);
  });

  it('without scheduling: cards are new, no revlog, leech and marked removed', async () => {
    const first = await importInto(await buildPackage(sampleSpec(), 3));
    const out = await exportApkg(
      first.col,
      first.media,
      { deckId: null, includeScheduling: false, includeMedia: false },
      { SQL: await getSql() },
    );
    const pkg = await readPackage(out.bytes, { SQL: await getSql() });
    expect(pkg.revlog).toEqual([]);
    expect(pkg.cards.every((c) => c.type === 0 && c.queue === 0)).toBe(true);
    const tags = pkg.notes.flatMap((x) => x.tags);
    expect(tags).not.toContain('leech');
    expect(tags).not.toContain('marked');
    expect(tags).toContain('vocab');
  });

  it('writes FSRS state with Anki keys, keeps custom data and converts study-clock dues', () => {
    const study = NOW - 10 * DAY;
    // frozen for 5 days in the past: real due = study due + 5 days
    const periods = [{ start: NOW - 20 * DAY, end: NOW - 15 * DAY }];
    const card = {
      ...makeCard({ state: 2, scheduledDays: 12, stability: 13.123456, difficulty: 5.43219 }),
      due: study,
      lastReview: study - 12 * DAY,
      ankiData: JSON.stringify({ s: 1, cd: '{"x":1}', pos: 3, extra: true }),
    };
    const crtDay = dayNumber(NOW - 400 * DAY);
    const row = cardRow(
      card,
      {
        crtDay,
        includeScheduling: true,
        configFor: () => config,
        periods,
        nowReal: NOW,
        rollover: 4,
        today: dayNumber(NOW),
      },
      0,
    );
    expect(row.type).toBe(2);
    expect(row.queue).toBe(2);
    expect(row.due).toBe(dayNumber(study + 5 * DAY) - crtDay);
    const data = JSON.parse(row.data);
    expect(Object.keys(data)).toEqual(['pos', 's', 'd', 'dr', 'decay', 'lrt', 'extra', 'cd']);
    expect(data).toMatchObject({ s: 13.1235, d: 5.432, dr: 0.9, decay: 0.154, cd: '{"x":1}' });
    // the last review was before the freeze: no shift
    expect(data.lrt).toBe(Math.floor((study - 12 * DAY) / 1000));
  });

  it('names files and converts steps like Anki', () => {
    expect(exportFileName('Lang::JP')).toBe('Lang - JP.apkg');
    expect(exportFileName('a/b?')).toBe('a_b_.apkg');
    expect(stepsToMinutes(['1m', '10m', '1h', '2d', '30s'])).toEqual([1, 10, 60, 2880, 0.5]);
  });
});

const LATEST = 'fixtures/latest.apkg';
const LEGACY2 = existsSync('fixtures/legacy2.apkg')
  ? 'fixtures/legacy2.apkg'
  : 'fixtures/legacy.apkg';

describe.skipIf(!existsSync(LATEST) || !existsSync(LEGACY2))(
  'round trip with real Anki exports',
  { timeout: 120_000 },
  () => {
    for (const file of [LATEST, LEGACY2]) {
      it(`${file}: import, export, import gives the same collection`, async () => {
        const first = await importInto(new Uint8Array(readFileSync(file)));
        const out = await exportApkg(
          first.col,
          first.media,
          { deckId: null, includeScheduling: true, includeMedia: true },
          { SQL: await getSql() },
        );
        const second = await importInto(out.bytes);
        expect(await view(second.col)).toEqual(await view(first.col));
      });
    }
  },
);

describe('deck language in exported packages', () => {
  it('keeps Deck.language and Deck.aiRole as extra deck keys', () => {
    const json = deckJson({
      id: 5,
      name: 'Polski',
      configId: 1,
      updatedAt: 0,
      language: 'pl',
      aiRole: 'vocab',
    });
    expect(json).toMatchObject({ pwaLanguage: 'pl', pwaAiRole: 'vocab' });
    expect(deckJson({ id: 6, name: 'X', configId: 1, updatedAt: 0 })).not.toHaveProperty(
      'pwaLanguage',
    );
  });
});
