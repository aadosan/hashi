import { describe, expect, it } from 'vitest';
import {
  addCardPrompt,
  addSchema,
  addCardRequest,
  cleanTopic,
  parseAddAnswer,
  parseAddReply,
  parseAddRequest,
} from '../../../src/core/ai/add-card.js';
import { generalNoteTypeDefs } from '../../../src/core/ai/card-types.js';
import { overviewLine, tagsFor } from '../../../src/core/ai/placement.js';

const deck = {
  name: 'Japanese::Vocabulary',
  description: 'words',
  cardTypes: ['ja-vocab'],
  lines: ['あした | tomorrow | time'],
};
const life = {
  name: 'Japanese::Phrases',
  description: 'general',
  cardTypes: ['ja-vocab', 'ja-phrase', 'ja-grammar'],
  lines: [],
};

describe('add-card request and answer', () => {
  it('validates the request and lists decks and card types in the prompt', () => {
    expect(parseAddRequest({ input: '', decks: [deck] }).ok).toBe(false);
    expect(parseAddRequest({ input: 'x', decks: [] }).ok).toBe(false);
    expect(parseAddRequest({ input: 'x', decks: [{ ...deck, cardTypes: ['made-up'] }] }).ok).toBe(
      false,
    );
    expect(parseAddRequest({ input: ' itadakimasu ', decks: [deck] })).toMatchObject({
      ok: true,
      input: 'itadakimasu',
    });
    const text = addCardRequest('itadakimasu', [deck, life]).systemInstruction.parts[0].text;
    expect(text).toContain('### Deck: Japanese::Vocabulary');
    expect(text).toContain('Card types: ja-vocab');
    expect(text).not.toMatch(/Marugoto|sentence deck/);
    expect(text).toContain(
      '- ja-grammar: Japanese Grammar. Fields: Japanese, Reading, Romaji, English, Example',
    );
    expect(text).toContain('あした | tomorrow');
  });

  it('keeps only items with an offered deck and a card type allowed there', () => {
    const word = {
      deck: 'Japanese::Vocabulary',
      cardType: 'ja-vocab',
      fields: { Japanese: '食べます（食べる）', English: 'to eat', Example: 'not a vocab field' },
      afterSort: '000010',
      reason: 'food',
      duplicate: null,
    };
    const items = parseAddAnswer(
      JSON.stringify({
        items: [
          word,
          { ...word, deck: 'Elsewhere' },
          { ...word, cardType: 'ja-phrase' },
          { ...word, deck: life.name, cardType: 'ja-phrase', afterSort: '' },
        ],
      }),
      [deck, life],
    );
    expect(items?.map((x) => [x.deck, x.cardType])).toEqual([
      ['Japanese::Vocabulary', 'ja-vocab'],
      [life.name, 'ja-phrase'],
    ]);
    expect(items?.[0].fields.Reading).toBe('');
    expect(items?.[0].fields.Example).toBeUndefined();
    expect(items?.[1].fields.Book).toBeUndefined();
    expect(items?.[1].afterSort).toBeNull();
    expect(parseAddAnswer('not json', [deck])).toBeNull();
  });

  it('continues a conversation: alternating turns ending with the user', () => {
    const answer = JSON.stringify({ items: [], message: '' });
    const ok = parseAddRequest({
      input: 'ittekimasu',
      decks: [life],
      turns: [
        { role: 'model', text: answer },
        { role: 'user', text: 'use kanji' },
      ],
    });
    expect(ok.ok).toBe(true);
    const body = addCardRequest('ittekimasu', [life], /** @type {any} */ (ok).turns);
    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(body.contents[2].parts[0].text).toBe('use kanji');
    // must alternate and end with the user's request
    expect(
      parseAddRequest({ input: 'x', decks: [life], turns: [{ role: 'model', text: answer }] }).ok,
    ).toBe(false);
    expect(
      parseAddRequest({ input: 'x', decks: [life], turns: [{ role: 'user', text: 'hi' }] }).ok,
    ).toBe(false);
  });

  it('reads the reply: items and a message, or just a message', () => {
    const item = {
      deck: life.name,
      cardType: 'ja-phrase',
      fields: { Japanese: '行ってきます', English: "I'm off" },
      afterSort: null,
      reason: '',
      duplicate: null,
    };
    expect(parseAddReply(JSON.stringify({ items: [item], message: 'Done' }), [life])).toMatchObject(
      {
        items: [{ fields: { Japanese: '行ってきます' } }],
        message: 'Done',
      },
    );
    expect(parseAddReply(JSON.stringify({ items: [], message: 'They mean…' }), [life])).toEqual({
      items: [],
      message: 'They mean…',
      dropped: 0,
    });
    expect(parseAddReply(JSON.stringify({ items: [], message: '' }), [life])).toEqual({
      items: [],
      message: '',
      dropped: 0,
    });
    // more than MAX_ITEMS: the rest is counted so the user is told
    const many = parseAddReply(JSON.stringify({ items: Array(12).fill(item), message: '' }), [
      life,
    ]);
    expect(many?.items).toHaveLength(10);
    expect(many?.dropped).toBe(2);
    expect(parseAddReply('nonsense', [life])).toBeNull();
  });

  it('cleans topics the model ran on into noise', () => {
    expect(cleanTopic('daily life stone0118000000000000')).toBe('daily life');
    expect(cleanTopic('3')).toBe('3');
    expect(cleanTopic('food')).toBe('food');
    expect(cleanTopic('one two three four')).toBe('one two three');
  });

  it('defines general-deck note types without textbook fields', () => {
    for (const def of generalNoteTypeDefs('ja')) {
      expect(def.fields).not.toContain('Book');
      expect(def.fields).not.toContain('Tier');
      expect(def.fields).toContain('Sort');
    }
  });
});

describe('placement', () => {
  it('builds tags from the language, topic, kind and direction', () => {
    expect(tagsFor('ja', 'Food court', 'vocab', 'production')).toEqual([
      'ja::dir::production',
      'ja::topic::food-court',
      'ja::type::vocab',
    ]);
    expect(tagsFor('pl', '', 'phrase', null)).toEqual(['pl::type::phrase']);
  });

  it('writes an overview line: word | meaning | topic', () => {
    expect(overviewLine({ Japanese: '<b>あ</b>', English: 'a', Topic: 'x' })).toBe('あ | a | x');
    expect(overviewLine({ Word: 'dom', Meaning: 'house', Topic: '' }, ['Word', 'Meaning'])).toBe(
      'dom | house | ',
    );
  });
});

describe('other study languages', () => {
  const polish = {
    name: 'Polski',
    description: 'Polish deck',
    cardTypes: ['pl-vocab', 'pl-phrase'],
    lines: ['kot | 猫 | animals'],
  };

  it('gives the Polish field rules and meanings in the chosen language, without Japanese ones', () => {
    const { system } = addCardPrompt('pies', [polish], 'JA');
    expect(system).toMatch(/learner of Polish/);
    expect(system).toMatch(/aspect pair/);
    expect(system).toMatch(/short meaning in Japanese/);
    expect(system).not.toMatch(/Romaji|Marugoto/);
  });

  it('keeps an item by its word field and checks the meaning language', () => {
    const items = parseAddAnswer(
      JSON.stringify({
        items: [
          { deck: 'Polski', cardType: 'pl-vocab', fields: { Word: 'pies', Meaning: '犬' } },
          { deck: 'Polski', cardType: 'pl-vocab', fields: { Meaning: '犬' } },
        ],
      }),
      [polish],
    );
    expect(items?.map((i) => i.fields.Word)).toEqual(['pies']);
    const body = { input: 'pies', decks: [polish] };
    expect(parseAddRequest({ ...body, meaning: 'JA' })).toMatchObject({ ok: true, meaning: 'JA' });
    expect(parseAddRequest({ ...body, meaning: 'xx' }).ok).toBe(false);
  });
});

describe('Add with AI: katakana', () => {
  const polish = { name: 'Polski', description: 'Polish deck', cardTypes: ['pl-vocab'], lines: [] };
  it('always fills Pronunciation: katakana for learners who read Japanese, else IPA', () => {
    expect(addCardPrompt('pies', [polish], 'JA', true).system).toMatch(/Pronunciation .*katakana/);
    expect(addCardPrompt('pies', [polish], 'PL', false).system).toMatch(
      /Pronunciation \(Polish cards\): always fill it.*IPA/,
    );
    expect(parseAddRequest({ input: 'pies', decks: [polish], katakana: true })).toMatchObject({
      katakana: true,
    });
  });
});

describe('addSchema', () => {
  it('requires the fields of the offered card types, each on its own', () => {
    const schema = addSchema([
      { name: 'Polski', description: '', cardTypes: ['pl-vocab'], lines: [] },
    ]);
    const fields = schema.properties.items.items.properties.fields;
    expect(fields.required).toEqual([
      'Word',
      'Pronunciation',
      'Meaning',
      'Grammar',
      'Example',
      'ExampleMeaning',
      'Topic',
      'Notes',
    ]);
    expect(schema.properties.items.items.properties.cardType.enum).toEqual(['pl-vocab']);
    expect(addSchema().properties.items.items.properties.fields.required).toContain('Japanese');
  });
});
