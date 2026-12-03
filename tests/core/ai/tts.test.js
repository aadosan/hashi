import { describe, expect, it } from 'vitest';
import {
  answerSpeech,
  parseTtsRequest,
  pcmToWav,
  speechItem,
  ttsKeySource,
  ttsSsml,
} from '../../../src/core/ai/tts.js';

describe('speechItem', () => {
  it('reads the Japanese field with its Reading field', () => {
    expect(
      speechItem(
        ['Japanese', 'Reading', 'Romaji', 'English'],
        ['<b>生</b>', 'なま', 'nama', 'raw'],
      ),
    ).toEqual({ text: '生', reading: 'なま' });
  });

  it('takes the reading from ruby syntax and drops it from the text', () => {
    expect(speechItem(['Front', 'Back'], ['日本[にほん]', 'Japan'])).toEqual({
      text: '日本',
      reading: 'にほん',
    });
  });

  it('falls back to the first field with Japanese in it', () => {
    expect(speechItem(['Polish', 'Answer'], ['dziękuję', 'ありがとう'])).toEqual({
      text: 'ありがとう',
      reading: '',
    });
  });

  it('drops brackets from the reading', () => {
    expect(speechItem(['Japanese', 'Reading'], ['旅行', 'りょこう(']).reading).toBe('りょこう');
    expect(speechItem(['Japanese', 'Reading'], ['旅行', 'りょこう (する)']).reading).toBe(
      'りょこう',
    );
  });

  it('gives no reading for kana text or a reading with kanji', () => {
    expect(speechItem(['Japanese', 'Reading'], ['すし', 'すし']).reading).toBe('');
    expect(speechItem(['Japanese', 'Reading'], ['生', '生']).reading).toBe('');
  });

  it('reads only the masu form of a verb', () => {
    const fields = ['Japanese', 'Reading', 'Romaji'];
    expect(
      speechItem(fields, [
        '見えます（見える）［見えて］',
        'みえます（みえる）［みえて］',
        'miemasu',
      ]),
    ).toEqual({ text: '見えます', reading: 'みえます' });
    expect(speechItem(fields, ['おしえます（おしえる）［おしえて］', '', 'oshiemasu']).text).toBe(
      'おしえます',
    );
    expect(speechItem(['Japanese'], ['（する）']).text).toBe('（する）');
  });

  it('is null without Japanese, and leaves out media', () => {
    expect(speechItem(['Front', 'Back'], ['cat', 'kot'])).toBeNull();
    expect(speechItem(['Japanese'], ['[sound:a.mp3]猫']).text).toBe('猫');
  });
});

describe('requests', () => {
  it('validates the client body', () => {
    expect(parseTtsRequest({ text: ' 橋 ', reading: 'はし' })).toEqual({
      ok: true,
      item: { text: '橋', reading: 'はし' },
      voice: 'ja-JP-NanamiNeural',
    });
    expect(parseTtsRequest({ text: '橋', voice: 'ja-JP-KeitaNeural' })).toMatchObject({
      voice: 'ja-JP-KeitaNeural',
    });
    // only the offered voices
    expect(parseTtsRequest({ text: '橋', voice: '../x' })).toMatchObject({
      voice: 'ja-JP-NanamiNeural',
    });
    expect(parseTtsRequest({ text: 'hello' }).ok).toBe(false);
    expect(parseTtsRequest({ text: '猫'.repeat(1000) }).ok).toBe(true);
    expect(parseTtsRequest({ text: '猫'.repeat(1001) }).ok).toBe(false);
    expect(parseTtsRequest(null).ok).toBe(false);
  });

  it('writes SSML in the voice, with the reading as an alias', () => {
    const ssml = ttsSsml({ text: '生', reading: 'なま' }, 'ja-JP-NanamiNeural');
    expect(ssml).toContain('xml:lang="ja-JP"');
    expect(ssml).toContain('<voice name="ja-JP-NanamiNeural">');
    expect(ssml).toContain('<sub alias="なま">生</sub>');
    expect(ttsSsml({ text: 'すし', reading: '' }, 'v')).not.toContain('<sub');
  });

  it('escapes the text', () => {
    expect(ttsSsml({ text: '<猫&犬>', reading: '' }, 'v')).toContain('&lt;猫&amp;犬&gt;');
    expect(ttsSsml({ text: '猫', reading: '"ね' }, 'v')).toContain('alias="&quot;ね"');
  });

  it('keys stored audio by text, reading, button and version', () => {
    const item = { text: '橋', reading: 'はし' };
    expect(ttsKeySource(item, 'f')).not.toBe(ttsKeySource({ text: '箸', reading: 'はし' }, 'f'));
    expect(ttsKeySource(item, 'f')).not.toBe(ttsKeySource(item, 'm'));
    expect(ttsKeySource(item, 'f')).toContain('tts@2');
  });
});

describe('answerSpeech', () => {
  it('reads the Japanese lines and skips readings and translations', () => {
    const md = [
      '**Examples**',
      '',
      '1. 毎日日本語を勉強します。',
      '   まいにちにほんごをべんきょうします。',
      '   mainichi nihongo o benkyou shimasu',
      '   I study Japanese every day.',
      '- 食べる (たべる) – to eat',
    ].join('\n');
    expect(answerSpeech(md)).toEqual({ text: '毎日日本語を勉強します。食べる。', reading: '' });
  });

  it('keeps a sentence whole across bold text and matches katakana with its reading', () => {
    const md = [
      '日本へ**いつごろ**来ましたか。',
      'にほんへいつごろきましたか。',
      'テストは**いつごろ**始まりますか。',
      'てすとはいつごろはじまりますか。',
    ].join('\n');
    expect(answerSpeech(md)?.text).toBe('日本へいつごろ来ましたか。テストはいつごろ始まりますか。');
  });

  it('turns ruby syntax into kanji and keeps a kana sentence of its own', () => {
    expect(answerSpeech('日本[にほん]に行きたい\nこんにちは')?.text).toBe(
      '日本に行きたい。こんにちは。',
    );
  });

  it('is null without Japanese', () => {
    expect(answerSpeech('Only **English** here.')).toBeNull();
  });
});

describe('pcmToWav', () => {
  it('writes a 16-bit mono WAV header', () => {
    const wav = pcmToWav(new Uint8Array([1, 2, 3, 4]), 24000);
    const v = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe('WAVE');
    expect(v.getUint32(24, true)).toBe(24000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(4);
    expect([...wav.slice(44)]).toEqual([1, 2, 3, 4]);
  });
});

describe('other study languages', () => {
  it('reads the word field of a Polish card, without notes in brackets', () => {
    expect(
      speechItem(['Polish', 'Meaning', 'Notes'], ['robić (ndk) / zrobić (dk)', 'する', ''], 'pl'),
    ).toEqual({ text: 'robić / zrobić', reading: '', lang: 'pl' });
    // no word field by name: the first field in Latin script
    expect(speechItem(['Front', 'Back'], ['犬', 'pies'], 'pl')?.text).toBe('pies');
    expect(speechItem(['Front'], ['犬'], 'pl')).toBeNull();
  });

  it('keeps Japanese audio ids and gives other languages their own', () => {
    const ja = { text: '猫', reading: 'ねこ' };
    expect(ttsKeySource(ja, 'f')).toBe(JSON.stringify(['tts@2', 'f', '猫', 'ねこ']));
    expect(ttsKeySource({ ...ja, lang: 'ja' }, 'f')).toBe(ttsKeySource(ja, 'f'));
    const pl = { text: 'kot', reading: '', lang: /** @type {const} */ ('pl') };
    const en = { ...pl, lang: /** @type {const} */ ('en') };
    expect(ttsKeySource(pl, 'f')).not.toBe(ttsKeySource(en, 'f'));
  });

  it('accepts Latin text for a Polish voice and speaks it as Polish', () => {
    expect(parseTtsRequest({ text: 'Dzień dobry', voice: 'pl-PL-MarekNeural' })).toEqual({
      ok: true,
      item: { text: 'Dzień dobry', reading: '', lang: 'pl' },
      voice: 'pl-PL-MarekNeural',
    });
    expect(ttsSsml({ text: 'kot', reading: '' }, 'pl-PL-ZofiaNeural')).toContain(
      'xml:lang="pl-PL"',
    );
  });

  it('reads the Polish of an answer explained in Japanese', () => {
    const md =
      '**Dzień dobry** は「こんにちは」の意味です。\n1. Dzień dobry, pani Anno!\n   アンナさん、こんにちは。';
    expect(answerSpeech(md, 'pl')?.text).toBe('Dzień dobry. Dzień dobry, pani Anno!');
  });

  it('reads only a selection when the explanation is in a Latin language too', () => {
    const md = 'Use **cat** for a pet. Example: The cat sleeps.';
    expect(answerSpeech(md, 'en')).toBeNull();
    expect(answerSpeech('The cat sleeps.', 'en', { selected: true })?.text).toBe('The cat sleeps.');
  });
});
