import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createStudySession } from '../../src/services/study.js';
import { cardContent } from '../../src/services/card-content.js';
import { replayRevlog } from '../../src/core/sched/replay.js';
import { at, DAY, MIN } from '../core/sched/helpers.js';
import { setTimeZone } from '../../src/core/sched/day.js';

let n = 0;
let time = at(2026, 7, 1, 10);
const now = () => time;

async function setup() {
  time = at(2026, 7, 1, 10);
  const storage = await createIdbStorage(`svc-${n++}`);
  const col = await createCollection(storage, { now });
  const types = await col.listNoteTypes();
  const byKind = (/** @type {number} */ k) =>
    /** @type {any} */ (types.find((t) => t.stockKind === k)).id;
  return { col, basic: byKind(1), reversed: byKind(2), cloze: byKind(5), typing: byKind(4) };
}

describe('collection service', () => {
  /** @type {Awaited<ReturnType<typeof setup>>} */
  let s;
  beforeEach(async () => {
    s = await setup();
  });

  it('creates defaults once', async () => {
    expect((await s.col.listDecks()).map((d) => d.name)).toEqual(['Default']);
    expect((await s.col.listNoteTypes()).map((t) => t.name).sort()).toEqual([
      'Basic',
      'Basic (and reversed card)',
      'Basic (type in the answer)',
      'Cloze',
    ]);
    const again = await createCollection(s.col.storage, { now });
    expect(await again.listNoteTypes()).toHaveLength(4);
  });

  it('sets the collection time zone once, only with complete data', async () => {
    await s.col.ensureTimeZone(false);
    expect((await s.col.getSettings()).timeZone).toBeNull();
    await s.col.updateSettings({ timeZone: 'Europe/Warsaw' });
    await s.col.ensureTimeZone(true);
    expect((await s.col.getSettings()).timeZone).toBe('Europe/Warsaw'); // another device's zone stays
    await s.col.updateSettings({ timeZone: null });
    await s.col.ensureTimeZone(true);
    expect((await s.col.getSettings()).timeZone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    setTimeZone(null);
  });

  it('sets a deck language (undoable) and reads voices stored before languages', async () => {
    const id = await s.col.createDeck('Polski::Słownictwo');
    const parent = (await s.col.listDecks()).find((d) => d.name === 'Polski');
    await s.col.setDeckLanguage(/** @type {any} */ (parent).id, 'pl');
    expect((await s.col.listDecks()).find((d) => d.name === 'Polski')?.language).toBe('pl');
    await s.col.undo.undo();
    expect((await s.col.listDecks()).find((d) => d.name === 'Polski')?.language).toBeUndefined();
    expect((await s.col.listDecks()).find((d) => d.id === id)?.language).toBeUndefined();

    await s.col.updateSettings(
      /** @type {any} */ ({ ttsVoices: { f: 'ja-JP-AoiNeural', m: 'x' } }),
    );
    const st = await s.col.getSettings();
    expect(st.ttsVoices.ja).toEqual({ f: 'ja-JP-AoiNeural', m: 'ja-JP-KeitaNeural' });
    expect(st.studyLanguage).toBe('ja');
  });

  it('defers defaults until the first sync and keeps positions after synced cards', async () => {
    const storage = s.col.storage;
    const res = await s.col.addNote({
      deckId: 1,
      noteTypeId: s.basic,
      fields: ['a', 'b'],
      tags: [],
    });
    expect(res).toBeTruthy();
    const empty = await createIdbStorage(`svc-${n++}`);
    const late = await createCollection(empty, { now, seedDefaults: false });
    expect(await late.listNoteTypes()).toEqual([]);
    // the first pull brings the server data, then the defaults are checked
    const synced = await Promise.all(
      /** @type {const} */ ([
        'decks',
        'deckConfigs',
        'noteTypes',
        'notes',
        'cards',
        'settings',
      ]).map(async (c) =>
        (await storage.list(c)).map((doc) => ({ type: 'put', collection: c, doc })),
      ),
    );
    await empty.write(/** @type {any} */ (synced.flat()));
    await late.afterFirstSync();
    expect(await late.listNoteTypes()).toHaveLength(4);
    const added = await late.addNote({
      deckId: 1,
      noteTypeId: s.basic,
      fields: ['c', 'd'],
      tags: [],
    });
    const positions = (await empty.list('cards')).map((c) => /** @type {any} */ (c).position);
    expect(new Set(positions).size).toBe(positions.length);
    expect(added).toBeTruthy();
  });

  it('switches and deletes presets; decks fall back to Default', async () => {
    const deckId = await s.col.createDeck('JP');
    const presetId = await s.col.separatePreset(deckId);
    const other = await s.col.createDeck('KR');
    await s.col.setDeckPreset(other, presetId);
    const listed = await s.col.listPresets();
    expect(listed.map((p) => [p.name, p.usage])).toEqual([
      ['Default', 1],
      ['JP', 2],
    ]);
    await expect(s.col.deletePreset(1)).rejects.toThrow();
    expect(await s.col.deletePreset(presetId)).toBe(2);
    expect((await s.col.deckConfig(other)).id).toBe(1);
    expect(await s.col.listPresets()).toHaveLength(1);
    await s.col.undo.undo();
    expect((await s.col.deckConfig(other)).id).toBe(presetId);
  });

  it('renames, adds and clones presets with unique names', async () => {
    const deckId = await s.col.createDeck('JP');
    const jp = await s.col.separatePreset(deckId);
    await s.col.updateDeckConfig(deckId, { newPerDay: 5 });
    await s.col.renamePreset(jp, '  Japanese ');
    expect((await s.col.deckConfig(deckId)).name).toBe('Japanese');
    await expect(s.col.renamePreset(jp, 'default')).rejects.toThrow(/already exists/);
    await expect(s.col.renamePreset(jp, ' ')).rejects.toThrow();
    await s.col.undo.undo();
    expect((await s.col.deckConfig(deckId)).name).toBe('JP');

    const fresh = await s.col.addPreset('Light');
    const clone = await s.col.addPreset('JP 2', jp);
    const listed = await s.col.listPresets();
    expect(listed.map((p) => [p.name, p.usage])).toEqual([
      ['Default', 1],
      ['JP', 1],
      ['JP 2', 0],
      ['Light', 0],
    ]);
    expect(listed.find((p) => p.id === clone)?.newPerDay).toBe(5);
    expect(listed.find((p) => p.id === fresh)?.newPerDay).toBe(20);
    await s.col.updatePreset(fresh, { newPerDay: 3 });
    expect((await s.col.getPreset(fresh))?.newPerDay).toBe(3);
  });

  it('pairs a waiting note type by the first field; the wait can change', async () => {
    const types = await s.col.listNoteTypes();
    const reversed = /** @type {any} */ (types.find((t) => t.id === s.reversed));
    // Basic cards wait 10 days for the Basic (and reversed) note with the same Front
    const basic = /** @type {any} */ (types.find((t) => t.id === s.basic));
    await s.col.saveNoteType({ ...basic, waitFor: { noteTypeId: reversed.id, days: 10 } });
    const rec = await s.col.addNote({
      deckId: 1,
      noteTypeId: s.reversed,
      fields: ['<b>犬</b>', 'dog'],
      tags: [],
    });
    const recCards = await s.col.cardsOfNote(/** @type {any} */ (rec).noteId);
    const prod = await s.col.addNote({
      deckId: 1,
      noteTypeId: s.basic,
      fields: ['犬', 'dog'],
      tags: [],
    });
    const [card] = await s.col.cardsOfNote(/** @type {any} */ (prod).noteId);
    expect(card.waitFor).toEqual({ card: recCards.find((c) => c.ord === 0)?.id, days: 10 });
    // no pair, no wait
    const lone = await s.col.addNote({
      deckId: 1,
      noteTypeId: s.basic,
      fields: ['猫', 'cat'],
      tags: [],
    });
    expect((await s.col.cardsOfNote(/** @type {any} */ (lone).noteId))[0].waitFor).toBeUndefined();

    expect(await s.col.setWaitDays([card.id], 3)).toBe(1);
    expect((await s.col.cardsOfNote(/** @type {any} */ (prod).noteId))[0].waitFor?.days).toBe(3);
    await s.col.setWaitDays([card.id], 0);
    expect((await s.col.cardsOfNote(/** @type {any} */ (prod).noteId))[0].waitFor).toBeUndefined();
    await s.col.undo.undo();
    expect((await s.col.cardsOfNote(/** @type {any} */ (prod).noteId))[0].waitFor?.days).toBe(3);
  });

  it('links the existing new cards of a waiting note type to their pairs', async () => {
    const types = await s.col.listNoteTypes();
    const basic = /** @type {any} */ (types.find((t) => t.id === s.basic));
    const add = (/** @type {number} */ nt, /** @type {string[]} */ fields) =>
      s.col.addNote({ deckId: 1, noteTypeId: nt, fields, tags: [] });
    const dogRec = await add(s.reversed, ['犬', 'dog']);
    await add(s.reversed, ['犬', 'hound']);
    const dog = await add(s.basic, ['犬', 'dog']);
    const cat = await add(s.basic, ['猫', 'cat']);
    await expect(s.col.applyWaitToExisting(s.basic)).rejects.toThrow();
    await s.col.saveNoteType({ ...basic, waitFor: { noteTypeId: s.reversed, days: 14 } });
    expect(await s.col.applyWaitToExisting(s.basic)).toEqual({
      linked: 1,
      unpaired: 1,
      unpairedNotes: ['猫'],
    });
    const recCard = (await s.col.cardsOfNote(/** @type {any} */ (dogRec).noteId)).find(
      (c) => c.ord === 0,
    );
    const [dogCard] = await s.col.cardsOfNote(/** @type {any} */ (dog).noteId);
    // the same second field wins over another note with the same first field
    expect(dogCard.waitFor).toEqual({ card: recCard?.id, days: 14 });
    expect((await s.col.cardsOfNote(/** @type {any} */ (cat).noteId))[0].waitFor).toBeUndefined();
    await s.col.undo.undo();
    expect((await s.col.cardsOfNote(/** @type {any} */ (dog).noteId))[0].waitFor).toBeUndefined();
  });

  it('removes unused copies of identical note types', async () => {
    const types = await s.col.listNoteTypes();
    const basic = /** @type {any} */ (types.find((t) => t.id === s.basic));
    const cloze = /** @type {any} */ (types.find((t) => t.id === s.cloze));
    const copies = [
      { ...basic, id: basic.id + 1000 },
      { ...basic, id: basic.id + 2000 },
      { ...cloze, id: cloze.id + 1000 },
      // edited by the user: not a duplicate
      { ...cloze, id: cloze.id + 2000, css: '.card { color: red }' },
    ];
    await s.col.storage.write(copies.map((doc) => ({ type: 'put', collection: 'noteTypes', doc })));
    // the newer Basic copy has notes, so every unused Basic goes
    await s.col.addNote({ deckId: 1, noteTypeId: basic.id + 2000, fields: ['a', 'b'], tags: [] });
    expect(await s.col.removeDuplicateNoteTypes()).toBe(3);
    const ids = (await s.col.listNoteTypes()).map((t) => t.id);
    expect(ids).toContain(basic.id + 2000);
    expect(ids).not.toContain(basic.id);
    expect(ids).toContain(cloze.id);
    expect(ids).not.toContain(cloze.id + 1000);
    expect(ids).toContain(cloze.id + 2000);
    expect(ids).toHaveLength(5);
    expect(await s.col.removeDuplicateNoteTypes()).toBe(0);
  });

  it('creates subdecks with parents and renames children along', async () => {
    const id = await s.col.createDeck(' Japanese :: N5 ');
    const names = () => s.col.listDecks().then((d) => d.map((x) => x.name).sort());
    expect(await names()).toEqual(['Default', 'Japanese', 'Japanese::N5']);
    expect(await s.col.createDeck('japanese::n5')).toBe(id);
    const parent = (await s.col.listDecks()).find((d) => d.name === 'Japanese');
    await s.col.renameDeck(/** @type {any} */ (parent).id, 'JP');
    expect(await names()).toEqual(['Default', 'JP', 'JP::N5']);
  });

  it('adds notes with generated cards and refuses empty fronts', async () => {
    const r = await s.col.addNote({
      deckId: 1,
      noteTypeId: s.reversed,
      fields: ['dog', 'pies'],
      tags: ['a', 'A', 'b'],
    });
    expect(r?.cardCount).toBe(2);
    const note = await s.col.getNote(/** @type {any} */ (r).noteId);
    expect(note?.tags).toEqual(['a', 'b']);
    expect(
      await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['', 'x'], tags: [] }),
    ).toBeNull();
  });

  it('generates new cloze cards on edit and reports empty ones', async () => {
    const r = /** @type {any} */ (
      await s.col.addNote({ deckId: 1, noteTypeId: s.cloze, fields: ['{{c1::a}}', ''], tags: [] })
    );
    const res = await s.col.updateNote(r.noteId, { fields: ['{{c2::a}} {{c3::b}}', ''] });
    expect(res).toEqual({ added: 2, nowEmpty: [0] });
    expect((await s.col.cardsOfNote(r.noteId)).map((c) => c.ord).sort()).toEqual([0, 1, 2]);
  });

  it('finds duplicates on the first field within the note type', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['<b>dog</b>', 'x'], tags: [] });
    expect(await s.col.findDuplicates(s.basic, 'dog')).toHaveLength(1);
    expect(await s.col.findDuplicates(s.reversed, 'dog')).toHaveLength(0);
  });

  it('deletes a deck with its cards and notes, and undoes it', async () => {
    const deckId = await s.col.createDeck('Temp');
    await s.col.addNote({ deckId, noteTypeId: s.basic, fields: ['q', 'a'], tags: [] });
    expect(await s.col.deleteDeck(deckId)).toEqual({ decks: 1, cards: 1 });
    expect((await s.col.snapshot()).notes).toHaveLength(0);
    await s.col.undo.undo();
    const snap = await s.col.snapshot();
    expect(snap.notes).toHaveLength(1);
    expect(snap.cards).toHaveLength(1);
    expect(snap.decks.map((d) => d.name)).toContain('Temp');
  });

  it('studies a deck: answer, bury sibling, undo', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.reversed, fields: ['dog', 'pies'], tags: [] });
    const session = await createStudySession(s.col, 1);
    let cur = await session.current();
    expect(cur.counts).toEqual({ new: 2, learn: 0, review: 0 });
    const first = /** @type {any} */ (cur.card);
    await session.answer(first, 3, 3000);
    cur = await session.current();
    // the sibling is buried; the answered card is in learning (due in 10 min, beyond learn-ahead? no: within 20 min)
    expect(cur.counts.new).toBe(0);
    expect(cur.card?.id).toBe(first.id);
    await session.undoLast();
    cur = await session.current();
    expect(cur.counts).toEqual({ new: 2, learn: 0, review: 0 });
  });

  it('keeps the mixed order for the whole session instead of re-mixing after each answer', async () => {
    for (let i = 0; i < 12; i++)
      await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: [`q${i}`, 'a'], tags: [] });
    let session = await createStudySession(s.col, 1);
    for (let i = 0; i < 4; i++) {
      const cur = await session.current();
      await session.answer(/** @type {any} */ (cur.card), 4, 1000); // Easy: straight to review
    }
    time += 60 * DAY;
    session = await createStudySession(s.col, 1);
    /** @type {string[]} */
    const kinds = [];
    for (let i = 0; i < 6; i++) {
      const cur = await session.current();
      kinds.push(cur.kind ?? '');
      await session.answer(/** @type {any} */ (cur.card), 4, 1000);
    }
    // 4 reviews among 8 new cards: Anki's Intersperser gives n r n n r n, not a block of 4 new
    expect(kinds).toEqual(['new', 'review', 'new', 'new', 'review', 'new']);
  });

  it('deletes the current note from a study session and undoes it', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.reversed, fields: ['a', 'b'], tags: [] });
    await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['c', 'd'], tags: [] });
    const session = await createStudySession(s.col, 1);
    const cur = await session.current();
    await session.act('deleteNote', /** @type {any} */ (cur.card));
    expect((await session.current()).counts.new).toBe(1);
    expect((await s.col.snapshot()).notes).toHaveLength(1);
    await session.undoLast();
    expect((await session.current()).counts.new).toBe(3);
  });

  it('revlog replay matches the stored state after real answers', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['q', 'a'], tags: [] });
    const session = await createStudySession(s.col, 1);
    for (const rating of /** @type {(1|2|3|4)[]} */ ([3, 3, 3, 2, 1, 3, 4])) {
      await session.reload();
      const [c] = (await s.col.snapshot()).cards;
      time = Math.max(time + MIN, c.due); // answer as soon as the card is due (no freeze: study = real)
      const cur = await session.current();
      expect(cur.card?.id).toBe(c.id);
      await session.answer(/** @type {any} */ (cur.card), rating, 1000);
    }
    const [card] = (await s.col.snapshot()).cards;
    const replayed = replayRevlog(card, await s.col.deckConfig(1), []);
    expect(replayed.due).toBe(card.due);
    expect(replayed.stability).toBe(card.stability);
  });

  it('shows nothing while frozen and resumes after unfreeze with shifted dues', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['q', 'a'], tags: [] });
    await s.col.freezeNow();
    let session = await createStudySession(s.col, 1);
    let cur = await session.current();
    expect(cur.frozen).toBe(true);
    expect(cur.card).toBeNull();
    expect((await s.col.freezeInfo()).frozen).toBe(true);
    time += 20 * DAY;
    expect((await s.col.freezeInfo()).longFreeze).toBe(true);
    await s.col.unfreezeNow();
    const info = await s.col.freezeInfo();
    expect(info.frozen).toBe(false);
    expect(info.catchUp).toBe(true);
    session = await createStudySession(s.col, 1);
    cur = await session.current();
    expect(cur.counts.new).toBe(1);
  });

  it('rejects "I was away since" when reviews exist in the period', async () => {
    await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['q', 'a'], tags: [] });
    const session = await createStudySession(s.col, 1);
    await session.answer(/** @type {any} */ ((await session.current()).card), 3, 1000);
    const reviewedAt = time;
    time += 10 * DAY;
    await expect(s.col.freezeAwaySince(reviewedAt - DAY)).rejects.toThrow(/reviews/);
    const info = await s.col.freezeInfo();
    expect(info.awaySinceDefault).toBeGreaterThan(reviewedAt);
    const p = await s.col.freezeAwaySince(info.awaySinceDefault);
    // whole days (wholeDaysEnd)
    expect((p.end - p.start) % DAY).toBe(0);
    expect(time - p.end).toBeGreaterThanOrEqual(0);
    expect(time - p.end).toBeLessThan(DAY);
    const clock = await s.col.clock();
    expect(clock.study).toBe(info.awaySinceDefault + (time - p.end));
  });

  it('clears a recovery plan that is over and reports the study day', async () => {
    await s.col.startRecovery(3);
    expect((await s.col.getSettings()).recovery).not.toBeNull();
    const first = await s.col.recoveryInfo();
    time += 10 * DAY;
    const info = await s.col.recoveryInfo();
    expect(info.active).toBeNull();
    expect(info.day).toBe(first.day + 10);
    expect((await s.col.getSettings()).recovery).toBeNull();
  });

  it('resets cards with a manual revlog entry that replays to new', async () => {
    const r = /** @type {any} */ (
      await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: ['q', 'a'], tags: [] })
    );
    const session = await createStudySession(s.col, 1);
    await session.answer(/** @type {any} */ ((await session.current()).card), 3, 1000);
    const [card] = await s.col.cardsOfNote(r.noteId);
    time += MIN;
    // Anki defaults: original position restored, counts kept
    await s.col.resetCards([card.id]);
    const [reset] = await s.col.cardsOfNote(r.noteId);
    expect(reset.state).toBe(0);
    expect(reset.position).toBe(card.position);
    expect(reset.reps).toBe(1);
    expect(reset.revlog.at(-1)).toMatchObject({ rating: 0, type: 4, keepCounts: true });
    const cfg = await s.col.deckConfig(1);
    expect(replayRevlog(reset, cfg, [])).toMatchObject({ state: 0, reps: 1, lastReview: null });
    // with counts reset
    await s.col.resetCards([card.id], { resetCounts: true });
    const [zeroed] = await s.col.cardsOfNote(r.noteId);
    expect(zeroed.reps).toBe(0);
    expect(replayRevlog(zeroed, cfg, [])).toMatchObject({ state: 0, reps: 0 });
  });

  it('restores original positions or moves cards to the end', async () => {
    const ids = [];
    for (const q of ['a', 'b', 'c']) {
      const r = /** @type {any} */ (
        await s.col.addNote({ deckId: 1, noteTypeId: s.basic, fields: [q, 'x'], tags: [] })
      );
      ids.push((await s.col.cardsOfNote(r.noteId))[0]);
    }
    const positions = ids.map((c) => c.position);
    const session = await createStudySession(s.col, 1);
    for (let i = 0; i < 3; i++)
      await session.answer(/** @type {any} */ ((await session.current()).card), 4, 1000);
    time += MIN;
    await s.col.resetCards(ids.map((c) => c.id));
    const restored = (await s.col.snapshot()).cards.filter((c) => ids.some((x) => x.id === c.id));
    expect(restored.map((c) => c.position).sort()).toEqual([...positions].sort());

    await s.col.resetCards(
      ids.map((c) => c.id),
      { restorePosition: false },
    );
    const moved = (await s.col.snapshot()).cards.filter((c) => ids.some((x) => x.id === c.id));
    expect(Math.min(...moved.map((c) => c.position))).toBeGreaterThan(Math.max(...positions));
    expect(new Set(moved.map((c) => c.position)).size).toBe(3);
  });
});

describe('card content', () => {
  it('renders a typing card with input and comparison', async () => {
    const { col, typing } = await setup();
    const nt = /** @type {any} */ (await col.getNoteType(typing));
    const content = cardContent({
      card: { id: 1, ord: 0, flag: 0 },
      note: { fields: ['Capital of France?', 'Paris'], tags: [] },
      noteType: nt,
      deckName: 'Default',
    });
    expect(content.hasTypeAnswer).toBe(true);
    expect(content.typeAnswer).toEqual({ field: 'Back', expected: 'Paris' });
    expect(content.question).toContain('id="typeans"');
    expect(content.answer('Paris').html).toContain('<span class=typeGood>Paris</span>');
  });

  it('extracts sound and tts tags', async () => {
    const { col, basic } = await setup();
    const nt = /** @type {any} */ (await col.getNoteType(basic));
    const content = cardContent({
      card: { id: 1, ord: 0, flag: 0 },
      note: { fields: ['[sound:a.mp3] hi', 'x'], tags: [] },
      noteType: nt,
      deckName: 'Default',
    });
    expect(content.questionAv).toEqual([{ type: 'sound', filename: 'a.mp3' }]);
    expect(content.question).toContain('data-av="q:0"');
  });
});
