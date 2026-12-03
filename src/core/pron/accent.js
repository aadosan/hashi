/**
 * Pitch accent dictionary (Kanjium accents.txt, CC BY-SA 4.0: "The pitch
 * accent notation ... were provided by Uros O. through his free database",
 * public/data/accents-v1.tsv). A line is `word<TAB>reading<TAB>accents`, the
 * reading empty when the word is kana, accents the downstep mora numbers
 * (0 = heiban), several separated by commas.
 *
 * The learner's pitch per mora (core/pron/pitch.js) is compared with the
 * high/low pattern of the word's accent; when the dictionary has no entry the
 * check compares with the model voice instead. Pure.
 */
import { morae, toKana } from './ja.js';

/** @typedef {Map<string, [string, number[]][]>} AccentIndex  kana -> [word, accents][] */

/**
 * @param {string} tsv
 * @returns {AccentIndex}
 */
export function parseAccents(tsv) {
  /** @type {AccentIndex} */
  const index = new Map();
  for (const line of tsv.split('\n')) {
    const [word, reading, acc] = line.split('\t');
    if (!word || !acc) continue;
    const kana = toKana(reading || word);
    if (!kana) continue;
    const accents = acc
      .split(',')
      .map((x) => Number(x))
      .filter((x) => Number.isInteger(x) && x >= 0);
    if (!accents.length) continue;
    const list = index.get(kana);
    if (list) list.push([word, accents]);
    else index.set(kana, [[word, accents]]);
  }
  return index;
}

/** @param {string} s */
const plain = (s) =>
  String(s ?? '')
    .replace(/[\s（(].*$/u, '')
    .trim();

/**
 * The accents of a card's word: by its kana reading; when the reading has
 * different accents for different words (あめ: 雨 1, 飴 0), the card's text
 * decides. Null when unknown or still ambiguous.
 * @param {AccentIndex} index
 * @param {string} text  the card's word (kanji or kana)
 * @param {string} kana  its reading (core/pron/ja.js kanaOf)
 * @returns {number[] | null}
 */
export function lookupAccent(index, text, kana) {
  const list = index.get(kana);
  if (!list) return null;
  const word = plain(text);
  const wordKana = toKana(word);
  const same = list.find(([w]) => w === word || (wordKana !== null && toKana(w) === wordKana));
  if (same) return same[1];
  const kinds = new Set(list.map(([, a]) => a.join(',')));
  return kinds.size === 1 ? list[0][1] : null;
}

/**
 * High / low per mora of an accent (the word alone, no particle).
 * @param {number} n  downstep after mora n; 0 = heiban
 * @param {number} count  morae
 * @returns {('H' | 'L')[]}
 */
export function accentPattern(n, count) {
  return Array.from({ length: count }, (_, k) => {
    if (n === 1) return k === 0 ? 'H' : 'L';
    if (k === 0) return 'L';
    return n === 0 || k < n ? 'H' : 'L';
  });
}

/**
 * @param {number} n
 * @param {number} count
 * @returns {'heiban' | 'atamadaka' | 'nakadaka' | 'odaka'}
 */
export function accentType(n, count) {
  if (n === 0) return 'heiban';
  if (n === 1) return 'atamadaka';
  return n >= count ? 'odaka' : 'nakadaka';
}

/** How far the learner must move where the pattern goes up or down (semitones). */
const USER_STEP = 0.5;
/** A jump where the pattern stays level. */
const USER_JUMP = 3;

/** @param {number} d @param {number} step */
const dir = (d, step) => (d >= step ? 'up' : d <= -step ? 'down' : 'level');

/**
 * The learner's levels against the patterns of the word's accents; the best
 * fitting accent is reported. Same shape as comparePitch (core/pron/pitch.js).
 * @param {number[]} levels  semitones per mora (NaN: no pitch)
 * @param {number[]} accents
 * @param {string} kana
 */
export function compareToAccent(levels, accents, kana) {
  const count = morae(kana).length;
  const idx = levels.map((_, k) => k).filter((k) => Number.isFinite(levels[k]));
  const results = accents.map((n) => {
    const pattern = accentPattern(n, count);
    /** @type {{from: number, to: number, ref: 'up' | 'down' | 'level', user: 'up' | 'down' | 'level', ok: boolean}[]} */
    const steps = [];
    for (let i = 1; i < idx.length; i++) {
      const a = idx[i - 1];
      const b = idx[i];
      const ref = pattern[a] === pattern[b] ? 'level' : pattern[b] === 'H' ? 'up' : 'down';
      const ud = levels[b] - levels[a];
      const ok =
        ref === 'level'
          ? Math.abs(ud) < USER_JUMP
          : ref === 'up'
            ? ud >= USER_STEP
            : ud <= -USER_STEP;
      steps.push({
        from: a,
        to: b,
        ref,
        user: dir(ud, ref === 'level' ? USER_JUMP : USER_STEP),
        ok,
      });
    }
    const judged = steps.filter((s) => s.ref !== 'level' || !s.ok);
    const good = judged.filter((s) => s.ok).length;
    return {
      accent: n,
      type: accentType(n, count),
      pattern,
      steps,
      ok: steps.every((s) => s.ok),
      score: judged.length ? good / judged.length : null,
    };
  });
  return results.reduce((best, r) =>
    (r.ok && !best.ok) || (r.ok === best.ok && (r.score ?? 1) > (best.score ?? 1)) ? r : best,
  );
}
