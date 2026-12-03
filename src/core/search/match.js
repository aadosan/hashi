/**
 * Evaluate search clauses and filter chips against notes and their cards.
 * A note matches when at least one of its cards satisfies all clauses.
 */
import { globToRegExp } from './parse.js';
import { stripHtml } from '../text/html.js';
import { classify, LEARN_AHEAD_MS, waitingUntil } from '../sched/queue.js';
import { dayNumber, DEFAULT_ROLLOVER_HOUR } from '../sched/day.js';

/** @typedef {import('./parse.js').Clause} Clause */
/** @typedef {import('../model/types.js').Note} Note */
/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').NoteType} NoteType */

/**
 * @typedef {object} MatchContext
 * @property {Map<number, string>} deckNames      deck id -> full name
 * @property {Map<number, NoteType>} noteTypes
 * @property {{real: number, study: number, frozen: boolean}} clock
 * @property {number} [rolloverHour]
 * @property {Map<number, Card>} [cardsById]  all cards, for is:waiting (the card a new card waits for)
 * @property {import('../sched/clock.js').FreezePeriod[]} [freezePeriods]
 */

/**
 * Card state names used by is: and the state chip.
 * @param {Card} card
 * @param {number} today
 */
export function cardStateName(card, today) {
  if (card.suspended) return 'suspended';
  if (card.buriedDay !== null && card.buriedDay >= today) return 'buried';
  if (card.state === 0) return 'new';
  if (card.state === 2) return 'review';
  return 'learn';
}

/**
 * @param {Clause[]} clauses
 * @param {MatchContext} ctx
 * @returns {(note: Note, card: Card) => boolean}
 */
export function compileClauses(clauses, ctx) {
  const rollover = ctx.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  const today = dayNumber(ctx.clock.study, rollover);
  /** @type {Map<number, string>} */
  const textCache = new Map();
  /** @param {Note} note */
  const textOf = (note) => {
    let t = textCache.get(note.id);
    if (t === undefined) {
      t = note.fields
        .map((f) => stripHtml(f))
        .join('\u001f')
        .toLowerCase();
      textCache.set(note.id, t);
    }
    return t;
  };

  /**
   * @param {import('./parse.js').Term} term
   * @returns {(note: Note, card: Card) => boolean}
   */
  const termTest = (term) => {
    /** @type {(note: Note, card: Card) => boolean} */
    let test = () => false;
    switch (term.kind) {
      case 'or': {
        // filter chips with several values: any of them
        const tests = term.terms.map(termTest);
        test = (n, c) => tests.some((t) => t(n, c));
        break;
      }
      case 'text': {
        const needle = term.value.toLowerCase();
        const re = needle.includes('*') ? globToRegExp(needle, false) : null;
        test = (note) => (re ? re.test(textOf(note)) : textOf(note).includes(needle));
        break;
      }
      case 'deck': {
        const re = globToRegExp(term.value);
        test = (_n, card) => {
          const name = ctx.deckNames.get(card.deckId) ?? '';
          // a deck matches itself and its subdecks
          const parts = name.split('::');
          return parts.some((_, i) => re.test(parts.slice(0, i + 1).join('::')));
        };
        break;
      }
      case 'tag': {
        const re = globToRegExp(term.value);
        test = (note) =>
          note.tags.some((tag) => {
            const parts = tag.split('::');
            return parts.some((_, i) => re.test(parts.slice(0, i + 1).join('::')));
          });
        break;
      }
      case 'note': {
        const re = globToRegExp(term.value);
        test = (note) => re.test(ctx.noteTypes.get(note.noteTypeId)?.name ?? '');
        break;
      }
      case 'is': {
        const v = term.value;
        const byId = ctx.cardsById ?? new Map();
        const periods = ctx.freezePeriods ?? [];
        test =
          v === 'waiting'
            ? // a new card held back until its pair was studied some days ago (Card.waitFor)
              (_n, card) => waitingUntil(card, byId, periods, today, rollover) !== null
            : v === 'due'
              ? (_n, card) => {
                  if (ctx.clock.frozen) return false;
                  const k = classify(card, ctx.clock.study, today, rollover, LEARN_AHEAD_MS);
                  return k === 'review' || k === 'learn';
                }
              : (_n, card) => cardStateName(card, today) === v;
        break;
      }
      case 'flag': {
        const v = term.value;
        test = (_n, card) => card.flag === v;
        break;
      }
      case 'added': {
        // card ids are creation times (real ms); "added:1" = added today (since the day cutoff)
        const minDay = dayNumber(ctx.clock.real, rollover) - term.value;
        test = (_n, card) => dayNumber(card.id, rollover) > minDay;
        break;
      }
    }
    return test;
  };

  const tests = clauses.map(({ term, negated }) => {
    const test = termTest(term);
    return negated ? (/** @type {Note} */ n, /** @type {Card} */ c) => !test(n, c) : test;
  });

  return (note, card) => tests.every((t) => t(note, card));
}
