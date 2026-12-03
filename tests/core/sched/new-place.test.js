import { describe, expect, it } from 'vitest';
import { newPlaces, moveToPlace } from '../../../src/core/sched/new-place.js';
import { makeCard } from './helpers.js';

/** deck 1: new cards 1..5 at positions 10..50, a studied and a suspended card; deck 2: one card */
const cards = () => [
  ...[1, 2, 3, 4, 5].map((id) => makeCard({ id, position: id * 10 })),
  makeCard({ id: 6, position: 5, state: 2 }),
  makeCard({ id: 7, position: 1, suspended: true }),
  makeCard({ id: 8, position: 1, deckId: 2 }),
];

/** queue order of deck 1 after applying the changes */
function order(all, changed) {
  const by = new Map(changed.map((c) => [c.id, c]));
  return all
    .map((c) => by.get(c.id) ?? c)
    .filter((c) => c.deckId === 1 && c.state === 0 && !c.suspended)
    .sort((a, b) => a.position - b.position || a.id - b.id)
    .map((c) => c.id);
}

describe('new-card places', () => {
  it('counts the place within each deck, skipping studied and suspended cards', () => {
    const p = newPlaces(cards());
    expect([1, 2, 3, 4, 5].map((id) => p.get(id))).toEqual([1, 2, 3, 4, 5]);
    expect(p.get(8)).toBe(1);
    expect(p.has(6) || p.has(7)).toBe(false);
  });

  it('moves a card forward and back with few changes', () => {
    const all = cards();
    const first = moveToPlace(all, new Set([5]), 1);
    expect(order(all, first)).toEqual([5, 1, 2, 3, 4]);
    expect(first.map((c) => c.id)).toEqual([5]);

    const middle = moveToPlace(all, new Set([1]), 3);
    expect(order(all, middle)).toEqual([2, 3, 1, 4, 5]);
    expect(middle.map((c) => c.id)).toEqual([1]);

    const last = moveToPlace(all, new Set([2]), 100);
    expect(order(all, last)).toEqual([1, 3, 4, 5, 2]);
  });

  it('moves several cards together in their order and leaves other decks alone', () => {
    const all = cards();
    const changed = moveToPlace(all, new Set([4, 2, 8]), 1);
    expect(order(all, changed)).toEqual([2, 4, 1, 3, 5]);
    expect(changed.some((c) => c.id === 8)).toBe(false); // already first in deck 2
  });

  it('bumps later cards when positions collide', () => {
    const all = [1, 2, 3].map((id) => makeCard({ id, position: id - 1 }));
    const changed = moveToPlace(all, new Set([3]), 2);
    const by = new Map(changed.map((c) => [c.id, c]));
    const ids = all
      .map((c) => by.get(c.id) ?? c)
      .sort((a, b) => a.position - b.position || a.id - b.id)
      .map((c) => c.id);
    expect(ids).toEqual([1, 3, 2]);
  });
});
