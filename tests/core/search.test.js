import { describe, expect, it } from 'vitest';
import { parseSearch } from '../../src/core/search/parse.js';
import { compileClauses } from '../../src/core/search/match.js';
import { clockAt } from '../../src/core/sched/clock.js';
import { dayNumber } from '../../src/core/sched/day.js';
import { at, DAY, makeCard, reviewCard } from './sched/helpers.js';

const NOW = at(2026, 6, 1, 12);

describe('parseSearch', () => {
  it('parses plain text, phrases and prefixes', () => {
    expect(
      parseSearch('dog "big cat" -deck:Japanese::N5 tag:verb* is:due flag:1 added:7').clauses,
    ).toEqual([
      { term: { kind: 'text', value: 'dog' }, negated: false },
      { term: { kind: 'text', value: 'big cat' }, negated: false },
      { term: { kind: 'deck', value: 'Japanese::N5' }, negated: true },
      { term: { kind: 'tag', value: 'verb*' }, negated: false },
      { term: { kind: 'is', value: 'due' }, negated: false },
      { term: { kind: 'flag', value: 1 }, negated: false },
      { term: { kind: 'added', value: 7 }, negated: false },
    ]);
  });

  it('supports quoted values after a prefix', () => {
    expect(parseSearch('deck:"My Deck"').clauses[0].term).toEqual({
      kind: 'deck',
      value: 'My Deck',
    });
  });

  it('reports bad values', () => {
    expect(parseSearch('is:whatever flag:x').errors).toEqual([
      'Unknown is:whatever',
      'Invalid flag:x',
    ]);
  });
});

describe('compileClauses', () => {
  const note = {
    id: 1,
    guid: 'g',
    noteTypeId: 9,
    fields: ['<b>Big</b> cat', 'Kot'],
    tags: ['animals::cats'],
    mod: 0,
    updatedAt: 0,
  };
  const deckNames = new Map([
    [1, 'Polish'],
    [2, 'Japanese::N5'],
  ]);
  const ctx = {
    deckNames,
    noteTypes: new Map([[9, /** @type {any} */ ({ name: 'Basic' })]]),
    clock: clockAt(NOW, []),
  };
  /** @param {string} q */
  const matches = (q, card) => compileClauses(parseSearch(q).clauses, ctx)(note, card);

  it('matches text across fields, ignoring HTML and case', () => {
    const card = makeCard();
    expect(matches('big', card)).toBe(true);
    expect(matches('"big cat"', card)).toBe(true);
    expect(matches('kot', card)).toBe(true);
    expect(matches('dog', card)).toBe(false);
    expect(matches('-dog', card)).toBe(true);
    expect(matches('b*t', card)).toBe(true);
  });

  it('matches decks including subdecks, tags including children, note types', () => {
    const card = makeCard({ deckId: 2 });
    expect(matches('deck:Japanese', card)).toBe(true);
    expect(matches('deck:japanese::n5', card)).toBe(true);
    expect(matches('deck:Jap*', card)).toBe(true);
    expect(matches('deck:Polish', card)).toBe(false);
    expect(matches('tag:animals', card)).toBe(true);
    expect(matches('tag:animals::cats', card)).toBe(true);
    expect(matches('tag:cats', card)).toBe(false);
    expect(matches('note:basic', card)).toBe(true);
  });

  it('matches states, flags and due', () => {
    const today = dayNumber(NOW);
    expect(matches('is:new', makeCard())).toBe(true);
    expect(matches('is:review is:due', reviewCard(NOW - DAY))).toBe(true);
    expect(matches('is:due', reviewCard(NOW + 3 * DAY))).toBe(false);
    expect(matches('is:suspended', makeCard({ suspended: true }))).toBe(true);
    expect(matches('is:buried', makeCard({ buriedDay: today }))).toBe(true);
    expect(matches('flag:2', makeCard({ flag: 2 }))).toBe(true);
  });

  it('nothing is due while frozen', () => {
    const frozenCtx = { ...ctx, clock: clockAt(NOW, [{ start: NOW - DAY, end: null }]) };
    expect(
      compileClauses(parseSearch('is:due').clauses, frozenCtx)(note, reviewCard(NOW - 5 * DAY)),
    ).toBe(false);
  });

  it('matches added:N by day', () => {
    expect(matches('added:1', makeCard({ id: NOW - 3_600_000 }))).toBe(true);
    expect(matches('added:1', makeCard({ id: NOW - 2 * DAY }))).toBe(false);
    expect(matches('added:3', makeCard({ id: NOW - 2 * DAY }))).toBe(true);
  });

  it('is:waiting matches a new card held back until its pair was studied', () => {
    const pair = makeCard({ id: 500 });
    const waiting = makeCard({ id: 501, waitFor: { card: 500, days: 3 } });
    const cardsById = new Map([
      [500, pair],
      [501, waiting],
    ]);
    const q = parseSearch('is:waiting').clauses;
    const run = (/** @type {any} */ card, byId = cardsById) =>
      compileClauses(q, { ...ctx, cardsById: byId, freezePeriods: [] })(note, card);
    expect(run(waiting)).toBe(true); // the pair has not been studied yet
    expect(run(pair)).toBe(false);
    // the pair was answered 5 days ago: 3 days have passed, the card is free
    const studied = { ...pair, revlog: [/** @type {any} */ ({ t: NOW - 5 * DAY, rating: 3 })] };
    expect(
      run(
        waiting,
        new Map([
          [500, studied],
          [501, waiting],
        ]),
      ),
    ).toBe(false);
    // answered yesterday: still waiting
    const yesterday = { ...pair, revlog: [/** @type {any} */ ({ t: NOW - DAY, rating: 3 })] };
    expect(
      run(
        waiting,
        new Map([
          [500, yesterday],
          [501, waiting],
        ]),
      ),
    ).toBe(true);
  });

  it('an "or" term (filter chips with several values) matches any of its terms', () => {
    /** @param {import('../../src/core/search/parse.js').Term[]} terms */
    const anyOf = (terms, card, more = []) =>
      compileClauses([{ term: { kind: 'or', terms }, negated: false }, ...more], ctx)(note, card);
    const tags = [
      { kind: /** @type {const} */ ('tag'), value: 'plants' },
      { kind: /** @type {const} */ ('tag'), value: 'animals' },
    ];
    expect(anyOf(tags, makeCard())).toBe(true);
    expect(anyOf([tags[0]], makeCard())).toBe(false);
    expect(anyOf([], makeCard())).toBe(false);
    const states = [
      { kind: /** @type {const} */ ('is'), value: /** @type {const} */ ('suspended') },
      { kind: /** @type {const} */ ('is'), value: /** @type {const} */ ('new') },
    ];
    expect(anyOf(states, makeCard())).toBe(true);
    expect(anyOf(states, makeCard({ suspended: true }))).toBe(true);
    expect(anyOf(states, reviewCard(NOW + DAY))).toBe(false);
    // ANDed with other clauses
    expect(anyOf(tags, makeCard({ deckId: 1 }), parseSearch('deck:Japanese').clauses)).toBe(false);
  });
});
