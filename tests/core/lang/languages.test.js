import { describe, expect, it } from 'vitest';
import {
  offersKatakana,
  deckLanguage,
  languageOfVoice,
  voicesByLanguage,
} from '../../../src/core/lang/languages.js';
import { buildDeckTree } from '../../../src/core/model/decks.js';

const deck = (/** @type {number} */ id, /** @type {string} */ name, language) => ({
  id,
  name,
  configId: 1,
  updatedAt: 0,
  ...(language ? { language } : {}),
});

describe('deckLanguage', () => {
  const tree = buildDeckTree(
    /** @type {any} */ ([
      deck(1, 'Textbook'),
      deck(2, 'Polski', 'pl'),
      deck(3, 'Polski::Słownictwo'),
      deck(4, 'Polski::Słownictwo::Jedzenie', 'en'),
    ]),
  );

  it('uses the deck’s own language, else the nearest parent’s, else the collection’s', () => {
    expect(deckLanguage(tree, 1, 'ja')).toBe('ja');
    expect(deckLanguage(tree, 2, 'ja')).toBe('pl');
    expect(deckLanguage(tree, 3, 'ja')).toBe('pl');
    expect(deckLanguage(tree, 4, 'ja')).toBe('en');
    expect(deckLanguage(tree, 99, 'pl')).toBe('pl');
  });
});

describe('voicesByLanguage', () => {
  it('reads the Japanese pair stored before languages', () => {
    const v = voicesByLanguage({ f: 'ja-JP-AoiNeural', m: 'ja-JP-DaichiNeural' });
    expect(v.ja).toEqual({ f: 'ja-JP-AoiNeural', m: 'ja-JP-DaichiNeural' });
    expect(v.pl).toEqual({ f: 'pl-PL-ZofiaNeural', m: 'pl-PL-MarekNeural' });
  });

  it('keeps chosen voices per language and drops ones of another language', () => {
    const v = voicesByLanguage({ pl: { f: 'pl-PL-AgnieszkaNeural', m: 'ja-JP-KeitaNeural' } });
    expect(v.pl).toEqual({ f: 'pl-PL-AgnieszkaNeural', m: 'pl-PL-MarekNeural' });
    expect(v.ja).toEqual({ f: 'ja-JP-NanamiNeural', m: 'ja-JP-KeitaNeural' });
  });

  it('finds the language of a voice', () => {
    expect(languageOfVoice('pl-PL-MarekNeural')?.code).toBe('pl');
    expect(languageOfVoice('x')).toBeUndefined();
  });
});

describe('offersKatakana', () => {
  it('only for a studied language other than Japanese', () => {
    expect(offersKatakana('ja')).toBe(false);
    expect(offersKatakana('pl')).toBe(true);
    expect(offersKatakana('en')).toBe(true);
  });
});
