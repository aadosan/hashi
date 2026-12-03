import { describe, expect, it } from 'vitest';
import { judgeJa, kanaOf, morae, toKana, variantsJa } from '../../../src/core/pron/ja.js';
import { forcedAlign } from '../../../src/core/pron/ctc.js';
import { comparePitch, moraSpans, pitchTrack, yin } from '../../../src/core/pron/pitch.js';
import { fakeLp } from '../../helpers/fake-lp.js';

const KANA =
  'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんがぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゃゅょっー';
const VOCAB = Object.fromEntries(['[PAD]', ...KANA].map((c, i) => [c, i]));

describe('Japanese kana', () => {
  it('turns katakana into hiragana and needs a reading for kanji', () => {
    expect(toKana('ビール')).toBe('びーる');
    expect(toKana('とうきょう。')).toBe('とうきょう');
    expect(toKana('東京')).toBeNull();
    expect(kanaOf({ text: '東京', reading: 'とうきょう' })).toBe('とうきょう');
    expect(kanaOf({ text: '東京', reading: '' })).toBeNull();
    expect(morae('きょうしつ')).toEqual(['きょ', 'う', 'し', 'つ']);
  });

  it('makes length variants', () => {
    const v = variantsJa('おばあさん');
    expect(v.get('おばさん')).toMatchObject({ kind: 'short', at: 1 });
    expect(variantsJa('せんせい').get('せんせ')?.kind).toBe('short');
    expect(variantsJa('とうきょう').get('ときょう')?.kind).toBe('short');
    expect(variantsJa('とうきょう').get('とうきょ')?.kind).toBe('short');
    expect(variantsJa('びーる').get('びる')?.kind).toBe('short');
    expect(variantsJa('きって').get('きて')?.kind).toBe('sokuon');
    expect(variantsJa('きて').get('きって')?.kind).toBe('sokuonExtra');
    expect(variantsJa('おばさん').get('おばあさん')?.kind).toBe('long');
    expect(variantsJa('きって').has('きって')).toBe(false);
  });

  it('judges a shortened vowel as a mistake', () => {
    const bad = judgeJa(fakeLp('おばさん', VOCAB, '[PAD]'), 'おばあさん', VOCAB, 0, 2);
    expect(bad).toMatchObject({ err: true, v: 'おばさん', kind: 'short', unclear: false });
    const good = judgeJa(fakeLp('おばあさん', VOCAB, '[PAD]'), 'おばあさん', VOCAB, 0, 2);
    expect(good).toMatchObject({ err: false, unclear: false });
    // no "say it again" gate for Japanese: only length is judged
    const other = judgeJa(fakeLp('さくら', VOCAB, '[PAD]'), 'おばあさん', VOCAB, 0, 2);
    expect(other.unclear).toBe(false);
  });
});

describe('pitch', () => {
  /** A tone gliding from f1 to f2 Hz. */
  function glide(/** @type {number} */ f1, /** @type {number} */ f2, sec = 0.6, sr = 16000) {
    const n = Math.round(sec * sr);
    const x = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      ph += (2 * Math.PI * (f1 + ((f2 - f1) * i) / n)) / sr;
      x[i] = 0.5 * Math.sin(ph) + 0.2 * Math.sin(2 * ph);
    }
    return x;
  }

  it('measures F0 with YIN', () => {
    const f0 = yin(glide(120, 120), 16000);
    const voiced = [...f0].filter(Boolean);
    expect(voiced.length).toBeGreaterThan(30);
    for (const v of voiced) expect(Math.abs(v - 120)).toBeLessThan(3);
  });

  it('finds the morae and compares the pattern with the reference', () => {
    const lp = fakeLp('あめ', VOCAB, '[PAD]');
    const spans = forcedAlign(lp, 'あめ', VOCAB, 0);
    expect(spans).toEqual([
      [2, 6],
      [6, 10],
    ]);
    const mspans = moraSpans(/** @type {[number, number][]} */ (spans), 'あめ');
    const f0 = new Float32Array(20);
    // reference: high then low (雨); learner: low then high (飴)
    for (let i = 4; i < 12; i++) f0[i] = 220;
    for (let i = 12; i < 20; i++) f0[i] = 180;
    const ref = pitchTrack(f0, mspans, 'あめ');
    expect(ref.levels[0]).toBeGreaterThan(ref.levels[1]);
    const wrong = pitchTrack(
      f0.map((v, i) => (i < 12 ? v * 0.8 : v * 1.2)),
      mspans,
      'あめ',
    );
    expect(comparePitch(ref.levels, ref.levels).ok).toBe(true);
    const c = comparePitch(ref.levels, wrong.levels);
    expect(c.ok).toBe(false);
    expect(c.steps[0]).toMatchObject({ from: 0, to: 1, ref: 'down', user: 'up', ok: false });
  });

  it('skips devoiced morae', () => {
    const c = comparePitch([1, NaN, -2], [1.5, NaN, -1]);
    expect(c.steps).toEqual([{ from: 0, to: 2, ref: 'down', user: 'down', ok: true }]);
  });
});
