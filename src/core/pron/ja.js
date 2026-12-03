/**
 * Japanese pronunciation check: vowel length (おばあさん / おばさん), the
 * small っ (きって / きて) and, with core/pron/pitch.js, the pitch accent.
 *
 * Same method as the Polish check (core/pron/pl.js): a
 * wav2vec2 model that writes hiragana (vumichien/wav2vec2-large-xlsr-japanese-
 * hiragana, ONNX) scores log P(recording | kana) for the reading and for
 * variants with a length mistake; a mistake when a variant fits better by more
 * than the threshold. Pure.
 */
import { ctcLogprob, greedy, lev } from './ctc.js';

/**
 * Threshold, from macOS voices (Kyoko, Eddy, Reed) saying correct and
 * shortened words (2026-11-05): correct words gave d < 0 except one
 * over-long variant (+3.1, covered by EXTRA_JA.long), shortened ones +1 to +19.
 * Real voices through a phone microphone may need a higher value (the Polish
 * one went from +2 to +10); try it with localStorage `pronThr.ja`.
 */
export const JA_THRESHOLD = 2;

/** Extra threshold for variants that are rarely real mistakes. @type {Record<string, number>} */
export const EXTRA_JA = { long: 4, sokuonExtra: 4 };

const SMALL = 'ゃゅょぁぃぅぇぉゎ';
const KANJI_RE = /[㐀-鿿豈-﫿々〆]/;

/** @type {Record<string, 'a' | 'i' | 'u' | 'e' | 'o'>} */
const VOWEL = {};
for (const [v, ks] of /** @type {const} */ ([
  ['a', 'あかさたなはまやらわがざだばぱゃぁゎ'],
  ['i', 'いきしちにひみりぎじぢびぴぃ'],
  ['u', 'うくすつぬふむゆるぐずづぶぷゅぅゔ'],
  ['e', 'えけせてねへめれげぜでべぺぇ'],
  ['o', 'おこそとのほもよろをごぞどぼぽょぉ'],
]))
  for (const k of ks) VOWEL[k] = v;

/** What lengthens a vowel in kana: おばあさん, おじいさん, くうき, せんせい / ねえ, とう / おおきい, and ー. */
const LONG = { a: 'あ', i: 'い', u: 'う', e: 'いえ', o: 'うお' };
/** Spelling of an over-long vowel in a variant. */
const LONG_SPELLING = { a: 'あ', i: 'い', u: 'う', e: 'い', o: 'う' };
/** Morae a っ can stand before (k, s, t, p rows). */
const GEMINABLE = new Set('かきくけこさしすせそたちつてとぱぴぷぺぽ');

/**
 * Hiragana of a kana text: katakana -> hiragana, ー kept, everything else
 * (punctuation, spaces, Latin) dropped. Null when the text has kanji (the
 * check needs the reading).
 * @param {string} text
 */
export function toKana(text) {
  const s = String(text ?? '');
  if (KANJI_RE.test(s)) return null;
  let out = '';
  for (const c of s) {
    const code = c.codePointAt(0) ?? 0;
    if (code >= 0x30a1 && code <= 0x30f6) out += String.fromCodePoint(code - 0x60);
    else if ((code >= 0x3041 && code <= 0x3096) || c === 'ー') out += c;
  }
  return out;
}

/**
 * The kana a Japanese speech item is checked against: its reading, else the
 * text when it is kana. Null when there is none or it is too long to judge.
 * @param {{text: string, reading: string}} item
 */
export function kanaOf(item) {
  const kana = toKana(item.reading || item.text);
  if (!kana || morae(kana).length < 1 || morae(kana).length > 20) return null;
  return kana;
}

/**
 * Morae: a small ゃゅょ... belongs to the kana before it.
 * @param {string} kana
 */
export function morae(kana) {
  /** @type {string[]} */
  const out = [];
  for (const c of kana) {
    if (SMALL.includes(c) && out.length) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}

/** The vowel a mora ends in, or null (ん, っ, ー). @param {string} mora */
const vowelOf = (mora) => VOWEL[mora[mora.length - 1]] ?? null;

/** @param {string | null} prevVowel @param {string} mora */
const lengthens = (prevVowel, mora) =>
  mora === 'ー' ||
  (prevVowel !== null && LONG[/** @type {keyof LONG} */ (prevVowel)].includes(mora));

/**
 * Length mistakes of a reading -> {desc, kind, at}: `at` is the mora index the
 * mistake is about. Kinds: short (a long vowel said short), long (a short
 * vowel said long), sokuon (っ left out), sokuonExtra (a っ that is not there).
 * @param {string} kana
 * @returns {Map<string, {desc: string, kind: string, at: number}>}
 */
export function variantsJa(kana) {
  const ms = morae(kana);
  /** @type {Map<string, {desc: string, kind: string, at: number}>} */
  const out = new Map();
  const join = (/** @type {string[]} */ xs) => xs.join('');
  for (let k = 0; k < ms.length; k++) {
    const m = ms[k];
    const prev = k > 0 ? ms[k - 1] : '';
    const without = join([...ms.slice(0, k), ...ms.slice(k + 1)]);
    if (k > 0 && lengthens(vowelOf(prev), m))
      out.set(without, { desc: `${prev}${m}→${prev}`, kind: 'short', at: k - 1 });
    if (m === 'っ')
      out.set(without, {
        desc: `${prev}っ${ms[k + 1] ?? ''}→${prev}${ms[k + 1] ?? ''}`,
        kind: 'sokuon',
        at: k,
      });
    const v = vowelOf(m);
    const next = ms[k + 1];
    if (v && !(next && lengthens(v, next))) {
      const ext = LONG_SPELLING[v];
      const nv = join([...ms.slice(0, k + 1), ext, ...ms.slice(k + 1)]);
      if (!out.has(nv)) out.set(nv, { desc: `${m}→${m}${ext}`, kind: 'long', at: k });
    }
    if (k > 0 && GEMINABLE.has(m[0]) && !['っ', 'ん', 'ー'].includes(prev)) {
      const nv = join([...ms.slice(0, k), 'っ', ...ms.slice(k)]);
      if (!out.has(nv))
        out.set(nv, { desc: `${prev}${m}→${prev}っ${m}`, kind: 'sokuonExtra', at: k });
    }
  }
  out.delete(kana);
  return out;
}

/** Like the Polish check: what the model heard is too far from the reading and its variants. */
export const UNCLEAR_JA = 0.6;

/** @param {string} heard @param {string} kana */
export function distanceJa(heard, kana) {
  const h = heard.replace(/[\s|]/g, '');
  return Math.min(
    ...[kana, ...variantsJa(kana).keys()].map((c) => lev(h, c) / Math.max(1, [...c].length)),
  );
}

/**
 * @typedef {import('./pl.js').PlVerdict & {at: number | null}} JaVerdict
 */

/**
 * @param {Float64Array[]} lp
 * @param {string} kana
 * @param {Record<string, number>} tok2id
 * @param {number} blank
 * @param {number} thr
 * @returns {JaVerdict}
 */
export function judgeJa(lp, kana, tok2id, blank, thr) {
  const good = ctcLogprob(lp, kana, tok2id, blank);
  /** @type {{d: number, m: number, v: string | null, desc: string | null, kind: string | null, at: number | null}} */
  let best = { d: -Infinity, m: -Infinity, v: null, desc: null, kind: null, at: null };
  for (const [v, info] of variantsJa(kana)) {
    const d = ctcLogprob(lp, v, tok2id, blank) - good;
    const m = d - (EXTRA_JA[info.kind] || 0);
    if (m > best.m) best = { d, m, v, desc: info.desc, kind: info.kind, at: info.at };
  }
  const heard = greedy(lp, tok2id, blank).replace(/\s+/g, '');
  // No "say it again" gate as in Polish: the model was
  // not trained on learners, so it often did not recognise a fine word; only
  // length (variant vs reading, both scored on the same recording) and pitch
  // are judged. `dist` stays for diagnostics.
  const dist = distanceJa(heard, kana);
  return { ...best, err: best.m > thr, unclear: false, heard, dist };
}
