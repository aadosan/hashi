/**
 * Deck tree helpers. Hierarchy comes from names ("Parent::Child"), as in Anki.
 */

/** @typedef {import('./types.js').Deck} Deck */

export const DECK_SEPARATOR = '::';

/** @param {string} name */
export function parentName(name) {
  const i = name.lastIndexOf(DECK_SEPARATOR);
  return i === -1 ? null : name.slice(0, i);
}

/** @param {string} name */
export function baseName(name) {
  return name.split(DECK_SEPARATOR).pop() ?? name;
}

/**
 * All ancestor names of a deck name, nearest first.
 * @param {string} name
 */
export function ancestorNames(name) {
  const out = [];
  let p = parentName(name);
  while (p !== null) {
    out.push(p);
    p = parentName(p);
  }
  return out;
}

/**
 * Normalize a user-entered deck name: trim each component, drop empty ones.
 * @param {string} name
 */
export function normalizeDeckName(name) {
  return name
    .split(DECK_SEPARATOR)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(DECK_SEPARATOR);
}

/**
 * @typedef {object} DeckTree
 * @property {Map<number, Deck>} byId
 * @property {Map<string, Deck>} byName
 * @property {Map<number, number[]>} children   deck id -> child ids, sorted by name
 * @property {number[]} roots
 */

/**
 * @param {Deck[]} decks
 * @returns {DeckTree}
 */
export function buildDeckTree(decks) {
  const sorted = [...decks].sort((a, b) => a.name.localeCompare(b.name));
  const byId = new Map(sorted.map((d) => [d.id, d]));
  const byName = new Map(sorted.map((d) => [d.name, d]));
  /** @type {Map<number, number[]>} */
  const children = new Map(sorted.map((d) => [d.id, []]));
  /** @type {number[]} */
  const roots = [];
  for (const d of sorted) {
    // nearest existing ancestor is the parent (tolerates missing intermediate decks)
    const parent = ancestorNames(d.name)
      .map((n) => byName.get(n))
      .find(Boolean);
    if (parent) children.get(parent.id)?.push(d.id);
    else roots.push(d.id);
  }
  return { byId, byName, children, roots };
}

/**
 * Deck id and all descendant ids, pre-order.
 * @param {DeckTree} tree
 * @param {number} id
 * @returns {number[]}
 */
export function subtreeIds(tree, id) {
  const out = [id];
  for (const c of tree.children.get(id) ?? []) out.push(...subtreeIds(tree, c));
  return out;
}

/**
 * Ancestor ids of a deck, nearest first.
 * @param {DeckTree} tree
 * @param {number} id
 */
export function ancestorIds(tree, id) {
  const deck = tree.byId.get(id);
  if (!deck) return [];
  return ancestorNames(deck.name)
    .map((n) => tree.byName.get(n)?.id)
    .filter((x) => x !== undefined);
}
