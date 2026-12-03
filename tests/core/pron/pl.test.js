// Polish check (core/pron/pl.js).
import { describe, expect, it } from 'vitest';
import {
  EXTRA,
  UNCLEAR,
  distance,
  judgePl,
  speakablePl,
  variants,
} from '../../../src/core/pron/pl.js';
import { ctcLogprob, trimSilence } from '../../../src/core/pron/ctc.js';
import { fakeLp } from '../../helpers/fake-lp.js';

const VOCAB = Object.fromEntries(
  ['<pad>', ...'aąbcćdeęfghijklłmnńoóprsśtuwyzźż'].map((c, i) => [c, i]),
);

describe('Polish variants', () => {
  it('has the typical mistakes, not natural speech', () => {
    const v = variants('szkoła');
    expect(v.get('skoła')?.kind).toBe('sz');
    expect(v.get('szkola')?.kind).toBe('lw');
    expect(v.get('szikoła')?.kind).toBe('vowel');
    expect(variants('Kraków').get('kuraków')?.kind).toBe('vowel');
    expect(variants('Kasia').has('kasza')).toBe(true);
    expect(variants('Kasia').has('kaszia')).toBe(false);
    expect(variants('proszę').has('prosze')).toBe(false);
    expect(variants('mąka').has('monka')).toBe(false);
    expect(variants('mąka').has('maka')).toBe(true);
    expect(variants('jest').get('jesto')?.kind).toBe('final');
    expect(variants('jutro').get('dżutro')?.kind).toBe('j');
    expect(variants('ja').get('dzia')?.kind).toBe('j');
    expect([...variants('wolniej').values()].some((x) => x.kind === 'j')).toBe(false);
    expect(variants('dobry').has('dobry')).toBe(false);
    expect(variants('dziękuję').get('dzinkuję')?.kind).toBe('nasalE');
    expect(variants('się').has('sin')).toBe(false);
  });
});

describe('Polish judge', () => {
  it('CTC prefers what was said', () => {
    const lp = fakeLp('skoła', VOCAB);
    expect(ctcLogprob(lp, 'skoła', VOCAB, 0)).toBeGreaterThan(
      ctcLogprob(lp, 'szkoła', VOCAB, 0) + 5,
    );
  });

  it('finds a mistake and passes the correct word', () => {
    const bad = judgePl(fakeLp('skoła', VOCAB), 'szkoła', VOCAB, 0, 2);
    expect(bad).toMatchObject({ err: true, v: 'skoła', kind: 'sz', unclear: false });
    expect(judgePl(fakeLp('szkoła', VOCAB), 'szkoła', VOCAB, 0, 2).err).toBe(false);
    expect(judgePl(fakeLp('skoła', VOCAB), 'szkoła', VOCAB, 0, bad.d + 1).err).toBe(false);
  });

  it('keeps the extra thresholds for l→r and r→l', () => {
    expect(EXTRA).toEqual({ 'l→r': 2, 'r→l': -10 });
    const lr = judgePl(fakeLp('porka', VOCAB), 'polka', VOCAB, 0, -Infinity);
    expect(lr.desc).toBe('l→r');
    expect(lr.m).toBe(lr.d - 2);
    const rl = judgePl(fakeLp('helbata', VOCAB), 'herbata', VOCAB, 0, -Infinity);
    expect(rl.m).toBe(rl.d + 10);
    expect(judgePl(fakeLp('helbata', VOCAB), 'herbata', VOCAB, 0, rl.d + 5).err).toBe(true);
  });

  it('says "again" for another word or noise', () => {
    const other = judgePl(fakeLp('telefon', VOCAB), 'szkoła', VOCAB, 0, 2);
    expect(other).toMatchObject({ err: false, unclear: true, heard: 'telefon' });
    expect(distance('szkola', 'szkoła')).toBeLessThan(UNCLEAR);
    expect(distance('telefon', 'szkoła')).toBeGreaterThanOrEqual(UNCLEAR);
  });

  it('judges words and short phrases only', () => {
    expect(speakablePl('Dzień dobry!')).toBe('Dzień dobry');
    expect(speakablePl('To jest bardzo długie zdanie do sprawdzenia')).toBeNull();
    expect(speakablePl('mama (f.)')).toBe('mama f');
  });
});

describe('trimSilence', () => {
  it('cuts silence at both ends', () => {
    const sr = 16000;
    const x = new Float32Array(sr * 3);
    for (let i = sr; i < sr * 1.5; i++) x[i] = Math.sin(i / 5) * 0.5;
    const y = trimSilence(x, sr);
    expect(y.length).toBeLessThan(sr * 1.1);
    expect(y.length).toBeGreaterThan(sr * 0.5);
  });
});
