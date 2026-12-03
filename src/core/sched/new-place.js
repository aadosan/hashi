/**
 * A new card's place in its deck's new-card queue (1 = the next new card), as the
 * Library shows it, and moving cards to a given place. Study takes new cards by
 * position, ties by card id (core/sched/queue.js), so this is the same order.
 * Moving keeps the order of the other cards and changes as few positions as it
 * can: a moved card takes its new neighbour's position (or one more), and later
 * cards are bumped only where they would otherwise come before it.
 * Pure.
 */

/** @typedef {import('../model/types.js').Card} Card */

/** @param {Card} a @param {Card} b */
const byQueue = (a, b) => a.position - b.position || a.id - b.id;

/** New cards that count for the queue of a deck: not suspended. @param {Card} c */
const queued = (c) => c.state === 0 && !c.suspended;

/**
 * Place of every queued new card in its own deck (1-based).
 * @param {Card[]} cards
 * @returns {Map<number, number>} card id -> place
 */
export function newPlaces(cards) {
  /** @type {Map<number, Card[]>} */
  const byDeck = new Map();
  for (const c of cards) {
    if (!queued(c)) continue;
    const list = byDeck.get(c.deckId);
    if (list) list.push(c);
    else byDeck.set(c.deckId, [c]);
  }
  /** @type {Map<number, number>} */
  const out = new Map();
  for (const list of byDeck.values()) list.sort(byQueue).forEach((c, i) => out.set(c.id, i + 1));
  return out;
}

/**
 * Move the chosen new cards so that, in each of their decks, they take places
 * `place`, `place + 1`, ... in their current order.
 * @param {Card[]} cards        every card (other decks are left alone)
 * @param {Set<number>} ids     cards to move (studied or suspended ones are skipped)
 * @param {number} place        1 = the next new card
 * @returns {Card[]}            the cards whose position changed
 */
export function moveToPlace(cards, ids, place) {
  /** @type {Map<number, Card[]>} */
  const byDeck = new Map();
  for (const c of cards) {
    if (!queued(c)) continue;
    const list = byDeck.get(c.deckId);
    if (list) list.push(c);
    else byDeck.set(c.deckId, [c]);
  }
  /** @type {Card[]} */
  const out = [];
  for (const list of byDeck.values()) {
    list.sort(byQueue);
    const moved = list.filter((c) => ids.has(c.id));
    if (!moved.length) continue;
    const others = list.filter((c) => !ids.has(c.id));
    const at = Math.min(Math.max(1, Math.floor(place)), others.length + 1) - 1;
    const order = [...others.slice(0, at), ...moved, ...others.slice(at)];
    // positions in queue order: keep each card's own position when it already
    // comes after the previous card, else the previous one's (or one more)
    let lastPos = -Infinity;
    let lastId = -Infinity;
    for (const [i, c] of order.entries()) {
      let pos = c.position;
      const next = order[i + 1];
      const fits =
        (pos > lastPos || (pos === lastPos && c.id > lastId)) &&
        (!next || pos < next.position || (pos === next.position && c.id < next.id));
      // a moved card that is out of place goes next to the card before it (or before the next one)
      if (ids.has(c.id) && !fits) pos = i === 0 ? Math.max(0, (next?.position ?? 0) - 1) : lastPos;
      if (pos < lastPos || (pos === lastPos && c.id < lastId)) pos = lastPos;
      if (pos === lastPos && c.id < lastId) pos = lastPos + 1;
      if (pos !== c.position) out.push({ ...c, position: pos });
      lastPos = pos;
      lastId = c.id;
    }
  }
  return out;
}
