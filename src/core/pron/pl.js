/**
 * Polish pronunciation check for a Japanese speaker, tuned on real recordings
 * in an earlier prototype (the same settings).
 *
 * Judged "by variants": rules turn the correct word into the typical mistakes
 * of a Japanese speaker (sz→s, l↔r, y→i, an inserted u, ...). The model
 * (wav2vec2 XLS-R pl, character CTC) gives log P(recording | spelling) for the
 * word and every variant; a mistake when a variant fits better by more than
 * the threshold. Pure.
 */
import { ctcLogprob, greedy, lev } from './ctc.js';

/** Threshold: +10 from a listening test of 150 words by Japanese speakers (+2 gave 29% false alarms). */
export const PL_THRESHOLD = 10;

const VOW = new Set('aeiouyąęó');

/** [spelling, mistake, tip kind (strings pron.tips.<kind>)] */
const SWAPS = [
  ['sz', 's', 'sz'],
  ['cz', 'c', 'cz'],
  ['rz', 'r', 'rz'],
  ['rz', 'z', 'rz'],
  ['ż', 'z', 'rz'],
  ['ź', 'z', 'zi'],
  ['ś', 's', 'si'],
  ['ś', 'sz', 'si'],
  ['ć', 'c', 'ci'],
  ['ć', 'cz', 'ci'],
  ['dż', 'dz', 'dzh'],
  ['dź', 'dz', 'dzi'],
  ['ł', 'l', 'lw'],
  ['l', 'r', 'lr'],
  ['r', 'l', 'lr'],
  ['w', 'ł', 'w'],
  ['y', 'i', 'y'],
  ['y', 'e', 'y'],
  ['w', 'b', 'wb'],
  ['ą', 'a', 'nasal'],
  ['ń', 'n', 'ni'],
  ['h', 'f', 'h'],
  ['ch', 'f', 'h'],
  // softening written with "i" (Kasia = Kaśa, ciocia, zima, nie, dziadek)
  ['si', 'szi', 'si'],
  ['si', 's', 'si'],
  ['ci', 'czi', 'ci'],
  ['ci', 'c', 'ci'],
  ['zi', 'żi', 'zi'],
  ['zi', 'z', 'zi'],
  ['ni', 'n', 'ni'],
  ['dzi', 'dz', 'dzi'],
];
// No ą→on and ę→en (natural before a consonant: mąka = monka), no final ę→e
// and no devoicing: Poles speak like that.

/** @param {string} word */
function units(word) {
  const out = [];
  let i = 0;
  while (i < word.length) {
    const two = word.slice(i, i + 2);
    const u = ['sz', 'cz', 'rz', 'ch', 'dz', 'dź', 'dż'].includes(two) ? two : word[i];
    out.push(u);
    i += u.length;
  }
  return out;
}

/** @param {string} text */
export function norm(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-ząćęłńóśźż ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Variant -> {desc, kind}.
 * @param {string} text
 * @returns {Map<string, {desc: string, kind: string}>}
 */
export function variants(text) {
  const w = norm(text);
  const out = new Map();
  for (const [a, b, kind] of SWAPS) {
    let start = 0;
    let k;
    while ((k = w.indexOf(a, start)) >= 0) {
      const rest = w.slice(k + a.length);
      // si/ci/zi + vowel: the "i" only softens (Kasia -> kasza, not kaszia)
      const bb = b.endsWith('i') && a.endsWith('i') && VOW.has(rest[0] || '') ? b.slice(0, -1) : b;
      out.set(w.slice(0, k) + bb + rest, { desc: `${a}→${bb}`, kind });
      start = k + 1;
    }
  }
  // j before a vowel read as in romaji (ja = ジャ, ju = ジュ): dż or dź
  for (let k = 0; k < w.length; k++) {
    if (w[k] === 'j' && VOW.has(w[k + 1] || '')) {
      for (const b of ['dż', 'dzi'])
        out.set(w.slice(0, k) + b + w.slice(k + 1), { desc: `j→${b}`, kind: 'j' });
    }
  }
  // ię before a consonant without the e: dziękuję -> dzinkuję (ジンクイェ).
  // ię -> ień before a consonant is natural, so the variant is only the lost e.
  for (let k = 0; k < w.length - 2; k++) {
    if (w[k] === 'i' && w[k + 1] === 'ę' && /[a-ząćęłńóśźż]/.test(w[k + 2]) && !VOW.has(w[k + 2]))
      out.set(w.slice(0, k) + 'in' + w.slice(k + 2), { desc: 'ię→in', kind: 'nasalE' });
  }
  const ws = w.split(' ');
  ws.forEach((word, wi) => {
    const us = units(word);
    for (let k = 0; k < us.length - 1; k++) {
      const c1 = us[k];
      const c2 = us[k + 1];
      if (!VOW.has(c1[c1.length - 1]) && !VOW.has(c2[0])) {
        const ins = ['t', 'd'].includes(c1)
          ? 'o'
          : ['ś', 'ć', 'ź', 'dź', 'sz', 'cz', 'ż', 'rz'].includes(c1)
            ? 'i'
            : 'u';
        const nw = us.slice(0, k + 1).join('') + ins + us.slice(k + 1).join('');
        out.set(ws.map((x, j) => (j === wi ? nw : x)).join(' '), {
          desc: `+${ins}`,
          kind: 'vowel',
        });
      }
    }
    const last = us[us.length - 1];
    if (last && !VOW.has(last[last.length - 1])) {
      const ins = ['t', 'd'].includes(last) ? 'o' : 'u';
      out.set(ws.map((x, j) => (j === wi ? word + ins : x)).join(' '), {
        desc: `+${ins}`,
        kind: 'final',
      });
    }
  });
  out.delete(w);
  return out;
}

/**
 * How far what the model heard is from the word and its variants (0 = the
 * same, 1 = as many changes as letters). On the test recordings another word
 * was >= 0.6 in 109/110 and correctly said words < 0.6 in 20/20.
 */
export const UNCLEAR = 0.6;

/** @param {string} heard @param {string} text */
export function distance(heard, text) {
  const h = heard.replace(/ /g, '');
  return Math.min(
    ...[norm(text), ...variants(text).keys()].map((c) => {
      const w = c.replace(/ /g, '');
      return lev(h, w) / Math.max(1, w.length);
    }),
  );
}

/**
 * Extra threshold per variant (from the listening test): a
 * Japanese r in place of l is an in-between sound Polish ears often accept,
 * so l→r only on a clear r; r→l the other way, stricter.
 * @type {Record<string, number>}
 */
export const EXTRA = { 'l→r': 2, 'r→l': -10 };

/**
 * @typedef {object} PlVerdict
 * @property {boolean} err       a variant fits better than the word (with a tip)
 * @property {boolean} unclear   neither the word nor a variant was heard: "say it again"
 * @property {string | null} v   the best variant
 * @property {string | null} desc
 * @property {string | null} kind
 * @property {number} d          log P(variant) - log P(word)
 * @property {number} m          d minus the variant's extra threshold
 * @property {string} heard
 * @property {number} dist
 */

/**
 * @param {Float64Array[]} lp
 * @param {string} text
 * @param {Record<string, number>} tok2id
 * @param {number} blank
 * @param {number} thr
 * @returns {PlVerdict}
 */
export function judgePl(lp, text, tok2id, blank, thr) {
  const good = ctcLogprob(lp, norm(text), tok2id, blank);
  /** @type {{d: number, m: number, v: string | null, desc: string | null, kind: string | null}} */
  let best = { d: -Infinity, m: -Infinity, v: null, desc: null, kind: null };
  for (const [v, info] of variants(text)) {
    const d = ctcLogprob(lp, v, tok2id, blank) - good;
    const m = d - (EXTRA[info.desc] || 0);
    if (m > best.m) best = { d, m, v, desc: info.desc, kind: info.kind };
  }
  const heard = norm(greedy(lp, tok2id, blank));
  const dist = distance(heard, text);
  // neither the word nor any variant can be heard: no verdict (no "mistake" either)
  const unclear = dist >= UNCLEAR;
  return { ...best, err: !unclear && best.m > thr, unclear, heard, dist };
}

/**
 * A word or short phrase of letters only (what the check can judge), or null.
 * @param {string} text
 */
export function speakablePl(text) {
  const s = String(text || '')
    .replace(/[!?.,…:;"„”«»()–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^[\p{L} ]+$/u.test(s) && s.split(' ').length <= 4 && s.length <= 40 ? s : null;
}
