import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createStudyDeck, setUpLanguage } from '../../src/services/language-setup.js';

describe('setUpLanguage', () => {
  it('creates a Polish deck with its preset and note types in one undoable step', async () => {
    const col = await createCollection(await createIdbStorage('lang-setup'), { now: () => 1000 });
    const { deckId, created } = await setUpLanguage(col, 'pl', 'Polski');
    expect(created).toBe(true);
    const deck = (await col.listDecks()).find((d) => d.id === deckId);
    expect(deck).toMatchObject({ name: 'Polski', language: 'pl', aiRole: 'all' });
    const cfg = await col.deckConfig(deckId);
    expect(cfg).toMatchObject({
      name: 'Polski',
      newPerDay: 10,
      learningSteps: ['1m', '10m', '1d'],
    });
    const types = await col.listNoteTypes();
    const rec = types.find((t) => t.name === 'Polish Vocab — Recognition');
    const prod = types.find((t) => t.name === 'Polish Vocab — Production');
    expect(rec?.fields.map((f) => f.name).slice(0, 3)).toEqual([
      'Word',
      'Pronunciation',
      'Meaning',
    ]);
    expect(prod?.waitFor).toEqual({ noteTypeId: rec?.id, days: 3 });
    expect(rec?.sortField).toBe(0); // the Library shows the word
    expect(types.some((t) => t.name === 'Polish Phrase')).toBe(true);

    // a manually added word pairs up: Production waits for Recognition
    await col.addNote({
      deckId,
      noteTypeId: /** @type {any} */ (rec).id,
      fields: ['kot', '', '猫'],
      tags: [],
    });
    const p = await col.addNote({
      deckId,
      noteTypeId: /** @type {any} */ (prod).id,
      fields: ['kot', '', '猫'],
      tags: [],
    });
    const cards = await col.storage.list('cards');
    expect(cards.find((c) => c.noteId === /** @type {any} */ (p).noteId)?.waitFor?.days).toBe(3);

    // run again: nothing new, the deck is kept
    expect((await setUpLanguage(col, 'pl', 'polski')).created).toBe(false);
    expect((await col.listNoteTypes()).filter((t) => t.name.startsWith('Polish')).length).toBe(4);
  });
});

describe('setUpLanguage for Japanese', () => {
  it('sets up a Japanese deck', async () => {
    const col = await createCollection(await createIdbStorage('lang-setup-ja'), {
      now: () => 1000,
    });
    const { deckId } = await setUpLanguage(col, 'ja', 'Japanese');
    expect((await col.listDecks()).find((d) => d.id === deckId)).toMatchObject({
      language: 'ja',
      aiRole: 'all',
    });
    expect((await col.deckConfig(deckId))?.learningSteps).toEqual(['1m', '10m', '1d']);
    const types = await col.listNoteTypes();
    const rec = types.find((t) => t.name === 'Japanese Vocab — Recognition (JP→EN)');
    const prod = types.find((t) => t.name === 'Japanese Vocab — Production (EN→JP)');
    expect(prod?.waitFor).toEqual({ noteTypeId: rec?.id, days: 3 });
  });
});

describe('createStudyDeck', () => {
  it('gives a new deck the studied language, Add with AI and its note types; one undo', async () => {
    const col = await createCollection(await createIdbStorage('study-deck'), { now: () => 1000 });
    await col.updateSettings({ studyLanguage: 'pl' });
    const id = await createStudyDeck(col, 'Słówka');
    const deck = (await col.listDecks()).find((d) => d.id === id);
    expect(deck).toMatchObject({ name: 'Słówka', language: 'pl', aiRole: 'all', configId: 1 });
    expect((await col.listNoteTypes()).filter((t) => t.name.startsWith('Polish')).length).toBe(4);
    await col.undo.undo();
    expect((await col.listDecks()).some((d) => d.id === id)).toBe(false);
    expect((await col.listNoteTypes()).some((t) => t.name.startsWith('Polish'))).toBe(false);
  });

  it('gives a Japanese deck the Japanese note types', async () => {
    const col = await createCollection(await createIdbStorage('study-deck-ja'), {
      now: () => 1000,
    });
    const id = await createStudyDeck(col, '日本語');
    expect((await col.listDecks()).find((d) => d.id === id)).toMatchObject({
      language: 'ja',
      aiRole: 'all',
    });
    expect((await col.listNoteTypes()).filter((t) => t.name.startsWith('Japanese')).length).toBe(4);
  });
});
