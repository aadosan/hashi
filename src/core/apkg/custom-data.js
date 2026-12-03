/**
 * Our own card data inside an Anki package. Anki keeps a card's custom data
 * (cards.data "cd", a JSON string; rslib/src/storage/card/data.rs, keys of at
 * most 8 bytes, 100 bytes in all) through sync and export but does nothing
 * with it, so a waiting card keeps its wait across Anki and back:
 *   wfc  the card it waits for (card id)
 *   wfd  days after that card is first studied
 * Pure.
 */

/**
 * Our own deck settings inside an Anki package: extra keys in the deck JSON,
 * which Anki keeps (rslib/src/decks/schema11.rs DeckCommonSchema11 `other`; in
 * schema 18 Deck.Common.other = 255, the same keys as JSON) and ignores.
 */
export const DECK_LANGUAGE_KEY = 'pwaLanguage';
export const DECK_AI_ROLE_KEY = 'pwaAiRole';
const AI_ROLES = ['all', 'vocab', 'phrase', 'grammar'];

/**
 * Deck.language and Deck.aiRole from those keys (invalid values dropped).
 * @param {Record<string, unknown> | null | undefined} json
 * @param {(v: unknown) => boolean} isLanguage
 * @returns {{language?: any, aiRole?: any}}
 */
export function deckExtras(json, isLanguage) {
  const lang = json?.[DECK_LANGUAGE_KEY];
  const role = json?.[DECK_AI_ROLE_KEY];
  return {
    ...(isLanguage(lang) ? { language: lang } : {}),
    ...(AI_ROLES.includes(/** @type {any} */ (role)) ? { aiRole: role } : {}),
  };
}

const WAIT_CARD = 'wfc';
const WAIT_DAYS = 'wfd';

/** @param {unknown} cd @returns {Record<string, unknown>} */
function parseCd(cd) {
  if (typeof cd !== 'string' || !cd) return {};
  try {
    const v = JSON.parse(cd);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * Card data with the card's wait written into "cd" (or removed when it has none).
 * @param {Record<string, unknown>} data  parsed cards.data
 * @param {{card: number, days: number} | undefined} waitFor
 * @returns {Record<string, unknown>}
 */
export function withWait(data, waitFor) {
  const cd = parseCd(data.cd);
  delete cd[WAIT_CARD];
  delete cd[WAIT_DAYS];
  if (waitFor) {
    cd[WAIT_CARD] = waitFor.card;
    cd[WAIT_DAYS] = waitFor.days;
  }
  const out = { ...data };
  if (Object.keys(cd).length) out.cd = JSON.stringify(cd);
  else delete out.cd;
  return out;
}

/**
 * The wait stored in a card's data, with the waited-for card id as in the package.
 * @param {string | null | undefined} dataJson  cards.data
 * @returns {{card: number, days: number} | null}
 */
export function waitFromData(dataJson) {
  if (!dataJson) return null;
  let data;
  try {
    data = JSON.parse(dataJson);
  } catch {
    return null;
  }
  const cd = parseCd(data?.cd);
  const card = Number(cd[WAIT_CARD]);
  const days = Number(cd[WAIT_DAYS]);
  return Number.isSafeInteger(card) && card > 0 && Number.isFinite(days) && days >= 0
    ? { card, days: Math.floor(days) }
    : null;
}
