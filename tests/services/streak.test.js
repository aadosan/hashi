import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createStudySession } from '../../src/services/study.js';
import { createStreakService } from '../../src/services/streak.js';
import { createLocalStreakStore } from '../../src/storage/streak-local.js';
import { dayNumber } from '../../src/core/sched/day.js';
import { dayOfDate } from '../../src/core/reminders/reminders.js';
import { at, DAY } from '../core/sched/helpers.js';

let n = 0;
let time = at(2026, 7, 1, 10);
const now = () => time;

function memoryKv() {
  /** @type {Map<string, string>} */
  const m = new Map();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
}

/** Two review cards due today (answered Easy 60 days ago). */
async function setup() {
  time = at(2026, 7, 1, 10);
  const storage = await createIdbStorage(`streak-${n++}`);
  const col = await createCollection(storage, { now });
  const basic = /** @type {any} */ ((await col.listNoteTypes()).find((t) => t.stockKind === 1)).id;
  for (const q of ['a', 'b'])
    await col.addNote({ deckId: 1, noteTypeId: basic, fields: [q, 'x'], tags: [] });
  const session = await createStudySession(col, 1);
  for (let i = 0; i < 2; i++) {
    const cur = await session.current();
    await session.answer(/** @type {any} */ (cur.card), 4, 1000);
  }
  time += 60 * DAY;
  const store = createLocalStreakStore(memoryKv());
  const streak = createStreakService({ col, store, now });
  return { col, store, streak };
}

/** Answer `count` cards of the Default deck with Good. */
async function answer(col, count) {
  const session = await createStudySession(col, 1);
  for (let i = 0; i < count; i++) {
    const cur = await session.current();
    if (!cur.card) return;
    await session.answer(/** @type {any} */ (cur.card), 3, 4000);
  }
}

describe('streak service', () => {
  /** @type {Awaited<ReturnType<typeof setup>>} */
  let s;
  beforeEach(async () => {
    s = await setup();
  });

  it('col.totalCounts counts the reviews due', async () => {
    expect((await s.col.totalCounts()).review).toBe(2);
  });

  it('does not mark while reviews remain', async () => {
    await answer(s.col, 1);
    expect(await s.streak.check()).toBe(false);
    expect(await s.store.read()).toEqual([]);
  });

  it('marks today when the last review is answered', async () => {
    await answer(s.col, 2);
    expect(await s.streak.check()).toBe(true);
    expect(await s.store.read()).toEqual([dayNumber(time)]);
    expect(await s.streak.check()).toBe(false); // already marked
    expect((await s.streak.info()).current).toBe(1);
  });

  it('does not mark without an answer today', async () => {
    await answer(s.col, 2);
    time += 1 * DAY; // nothing due, nothing answered
    expect(await s.streak.check()).toBe(false);
  });

  it('clears a day with nothing due after one answer', async () => {
    await answer(s.col, 2);
    time += 1 * DAY;
    const basic = /** @type {any} */ ((await s.col.listNoteTypes()).find((t) => t.stockKind === 1))
      .id;
    await s.col.addNote({ deckId: 1, noteTypeId: basic, fields: ['new', 'x'], tags: [] });
    await answer(s.col, 1); // the new card
    expect(await s.streak.check()).toBe(true);
  });

  it('does not mark while frozen', async () => {
    await answer(s.col, 2);
    await s.col.freezeNow();
    expect(await s.streak.check()).toBe(false);
  });

  it('respects the review limit', async () => {
    await s.col.updatePreset(1, { reviewsPerDay: 1 });
    await answer(s.col, 1);
    expect(await s.streak.check()).toBe(true);
  });

  it('an answer at 01:00 clears the previous study day', async () => {
    const d = new Date(time);
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    time = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 1).getTime();
    await answer(s.col, 2);
    expect(await s.streak.check()).toBe(true);
    expect(await s.store.read()).toEqual([dayOfDate(dateKey)]);
  });

  it('reads the store once for info, check and snapshot', async () => {
    let reads = 0;
    const store = { read: () => (reads++, s.store.read()), add: (d) => s.store.add(d) };
    const streak = createStreakService({ col: s.col, store, now });
    await answer(s.col, 2);
    await streak.info();
    await streak.check();
    await streak.snapshot([]);
    expect(reads).toBe(1);
    expect((await streak.snapshot([])).cleared).toBe(true);
  });

  it('snapshot carries the collection zone and uses given cards', async () => {
    const snap = await s.streak.snapshot([]);
    expect(snap.tz).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(snap.secPerCard).toBe(8); // no cards given: the default
  });

  it('seed counts dates without a time zone', async () => {
    await s.streak.seed('2026-08-01');
    expect((await s.store.read())[0]).toBe(dayOfDate('2026-08-01'));
  });

  it('seed adds the days up to yesterday', async () => {
    const from = new Date(time - 56 * DAY);
    const iso = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
    expect(await s.streak.seed(iso)).toBe(56);
    expect(await s.streak.info()).toMatchObject({ current: 56, clearedToday: false });
  });

  it('snapshot for reminders: streak, study date and seconds per card', async () => {
    await answer(s.col, 2);
    await s.streak.check();
    const snap = await s.streak.snapshot((await s.col.snapshot()).cards);
    expect(snap).toMatchObject({ n: 1, cleared: true, frozen: false });
    expect(snap.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(snap.secPerCard).toBe(2.5); // median of 1 s, 1 s, 4 s, 4 s
  });
});
