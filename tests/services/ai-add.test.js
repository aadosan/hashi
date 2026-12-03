import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { createCollection } from '../../src/services/collection.js';
import { createAiAdd } from '../../src/services/ai-add.js';
import { buildQueue } from '../../src/core/sched/queue.js';
import { buildDeckTree } from '../../src/core/model/decks.js';
import { clockAt } from '../../src/core/sched/clock.js';
import { at, DAY } from '../core/sched/helpers.js';

let n = 0;
let time = at(2026, 10, 1, 10);

/** A Japanese word suggestion for the deck `deck`. */
const japaneseWord = (/** @type {string} */ deck, over = {}) => ({
  deck,
  cardType: 'ja-vocab',
  fields: {
    Japanese: '猫舌',
    Reading: 'ねこじた',
    Romaji: 'nekojita',
    English: 'sensitive to hot food',
    Topic: 'food',
    Notes: '',
  },
  afterSort: null,
  reason: '',
  duplicate: null,
  ...over,
});

/** A collection with a Japanese deck; `mark` sets its "Add with AI" role. */
async function setup({ mark = true } = {}) {
  time = at(2026, 10, 1, 10);
  const col = await createCollection(await createIdbStorage(`aiadd-${n++}`), { now: () => time });
  const deckId = await col.createDeck('Japanese');
  if (mark) await col.setDeckAiRole(deckId, 'all');
  /** @type {any[]} */
  const asked = [];
  const ai = {
    available: true,
    suggestCard: async (
      /** @type {string} */ input,
      /** @type {any[]} */ decks,
      /** @type {any[]} */ _turns,
      /** @type {string} */ meaning,
    ) => {
      asked.push({ input, decks, meaning });
      return { model: 'm', suggestions: [japaneseWord('Japanese')] };
    },
  };
  return { col, deckId, aiAdd: createAiAdd(col, /** @type {any} */ (ai)), asked };
}

describe('Add with AI', () => {
  it('offers no deck until one is marked', async () => {
    const { col, deckId, aiAdd } = await setup({ mark: false });
    expect(await aiAdd.offeredDecks()).toBe(0);
    await expect(aiAdd.suggest('neko')).rejects.toThrow('no_decks');
    await col.setDeckAiRole(deckId, 'vocab');
    expect(await aiAdd.offeredDecks()).toBe(1);
  });

  it('offers marked decks with their Recognition notes as overview', async () => {
    const { aiAdd, asked } = await setup();
    await aiAdd.save(japaneseWord('Japanese'));
    const { decks } = await aiAdd.suggest('neko');
    expect(decks.map((d) => d.deck.name)).toEqual(['Japanese']);
    expect(decks[0].cardTypes.map((c) => c.id)).toEqual(['ja-vocab', 'ja-phrase', 'ja-grammar']);
    const offered = asked[0].decks[0];
    expect(offered.description).toMatch(/Japanese deck/);
    // Production notes repeat their Recognition notes, so they are left out
    expect(offered.lines).toEqual(['猫舌 | sensitive to hot food | food']);
  });

  it('japanese vocab makes a waiting production card', async () => {
    const { col, aiAdd, deckId } = await setup();
    const word = japaneseWord('Japanese');
    const plan = await aiAdd.plan(word);
    // the preview has both cards before anything is saved
    expect(plan.items.map((i) => i.noteType.name)).toEqual([
      'Japanese Vocab — Recognition (JP→EN)',
      'Japanese Vocab — Production (EN→JP)',
    ]);
    expect(plan.productionDays).toBe(3);
    const r = await aiAdd.save(word);
    expect([r.sortPrimary, r.sortProduction]).toEqual(['000010', '000015']);
    const snap = await col.snapshot();
    const [rec, prod] = r.created.map((c) => snap.notes.find((x) => x.id === c.noteId));
    expect(rec?.fields.slice(0, 4)).toEqual([
      '猫舌',
      'ねこじた',
      'nekojita',
      'sensitive to hot food',
    ]);
    expect(rec?.tags).toEqual(['ja::dir::recognition', 'ja::topic::food', 'ja::type::vocab']);
    expect(prod?.tags).toContain('ja::dir::production');
    // the editor offers the assistant for notes made with AI
    expect([rec?.source, prod?.source]).toEqual(['ai', 'ai']);

    // Production waits PRODUCTION_DELAY_DAYS after its Recognition card is first studied
    const byNote = (/** @type {number} */ id) =>
      /** @type {any} */ (snap.cards.find((c) => c.noteId === id));
    const recCard = byNote(r.created[0].noteId);
    const prodCard = byNote(r.created[1].noteId);
    expect(prodCard.waitFor).toEqual({ card: recCard.id, days: 3 });
    const queue = (/** @type {any[]} */ cards, /** @type {number} */ t) =>
      buildQueue(
        {
          cards,
          tree: buildDeckTree(snap.decks),
          configFor: () => ({ ...snap.configs[0], newPerDay: 100 }),
          clock: clockAt(t, []),
          periods: [],
          catchUp: false,
        },
        deckId,
      ).main.map((c) => c.noteId);
    expect(queue(snap.cards, time)).not.toContain(prodCard.noteId);
    const studied = snap.cards.map((c) =>
      c.id === recCard.id
        ? { ...c, state: 2, due: time + 30 * DAY, revlog: [{ t: time, rating: 3, type: 0 }] }
        : c,
    );
    expect(queue(studied, time + 2 * DAY)).not.toContain(prodCard.noteId);
    expect(queue(studied, time + 3 * DAY)).toContain(prodCard.noteId);

    // the wait can be changed for one word in the preview; words follow each other
    const custom = await aiAdd.save({
      ...word,
      fields: { ...word.fields, Japanese: '猫背' },
      productionDays: 5,
    });
    expect(custom.sortPrimary).toBe('000020');
    const customProd = (await col.storage.list('cards')).find(
      (c) => /** @type {any} */ (c).noteId === custom.created[1].noteId,
    );
    expect(/** @type {any} */ (customProd).waitFor.days).toBe(5);
  });

  it('adds a phrase with the Japanese note type and its own look', async () => {
    const { col, aiAdd } = await setup();
    const r = await aiAdd.save({
      ...japaneseWord('Japanese'),
      cardType: 'ja-phrase',
      fields: {
        Japanese: 'いただきます',
        Reading: '',
        Romaji: 'itadakimasu',
        English: 'said before eating',
        Topic: 'food',
        Notes: '',
      },
    });
    expect(r.created).toHaveLength(1);
    expect(r.items[0].tags).toEqual(['ja::topic::food', 'ja::type::phrase']);
    expect(r.items[0].position).toBeUndefined();
    const nt = (await col.listNoteTypes()).find((t) => t.name === 'Japanese Phrase');
    expect(nt?.fields.map((f) => f.name)).toEqual([
      'Japanese',
      'Reading',
      'Romaji',
      'English',
      'Topic',
      'Notes',
      'Sort',
    ]);
    expect(nt?.css).toContain('.jp');
    // the Library lists notes by their word, not by the Sort number
    expect(nt?.sortField).toBe(0);
  });

  it('warns about duplicates and refuses unknown decks and card types', async () => {
    const { aiAdd } = await setup();
    await aiAdd.save(japaneseWord('Japanese'));
    expect((await aiAdd.plan(japaneseWord('Japanese'))).warnings).toContain('duplicate:Japanese');
    await expect(aiAdd.plan(japaneseWord('New deck'))).rejects.toThrow('deck');
    await expect(aiAdd.plan(japaneseWord('Japanese', { cardType: 'pl-vocab' }))).rejects.toThrow(
      'card_type',
    );
  });

  it('adds to a deck of another language with its general card types', async () => {
    const { col, aiAdd, asked } = await setup();
    const polski = await col.createDeck('Polski');
    await col.setDeckLanguage(polski, 'pl');
    await col.setDeckAiRole(polski, 'all');
    await col.updateSettings({ aiLanguage: 'JA' });
    const { decks } = await aiAdd.suggest('kot');
    expect(decks.find((d) => d.deck.id === polski)?.cardTypes.map((c) => c.id)).toEqual([
      'pl-vocab',
      'pl-phrase',
      'pl-grammar',
    ]);
    // meanings are asked for in the explanation language
    expect(asked[0].meaning).toBe('JA');
    expect(asked[0].decks.find((/** @type {any} */ d) => d.name === 'Polski').description).toMatch(
      /Polish deck/,
    );
    const word = {
      deck: 'Polski',
      cardType: 'pl-vocab',
      fields: {
        Word: 'kot',
        Meaning: '猫',
        Grammar: 'm',
        Example: 'Mam kota.',
        ExampleMeaning: '猫を飼っています。',
        Topic: 'animals',
        Notes: '',
      },
      afterSort: null,
      reason: '',
      duplicate: null,
    };
    const r = await aiAdd.save(word);
    expect(r.items.map((i) => i.noteType.name)).toEqual([
      'Polish Vocab — Recognition',
      'Polish Vocab — Production',
    ]);
    expect(r.items[0].tags).toContain('pl::topic::animals');
    const rec = (await col.storage.list('notes')).find((x) => x.id === r.created[0].noteId);
    // Word, Pronunciation (none in this suggestion), Meaning
    expect(rec?.fields.slice(0, 3)).toEqual(['kot', '', '猫']);
    expect((await aiAdd.plan(word)).warnings).toContain('duplicate:Polski');
    // a deck for words only offers the word type
    await col.setDeckAiRole(polski, 'vocab');
    const again = await aiAdd.suggest('pies');
    expect(again.decks.find((d) => d.deck.id === polski)?.cardTypes.map((c) => c.id)).toEqual([
      'pl-vocab',
    ]);
  });
});
