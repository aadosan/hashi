import { describe, expect, it } from 'vitest';
import {
  compareAnswer,
  findTypeAnswer,
  questionWithInput,
  answerWithComparison,
} from '../../../src/core/template/type-answer.js';
import { getOpcodes } from '../../../src/core/template/diff.js';
import { extractAvTags } from '../../../src/core/template/av.js';

describe('getOpcodes (Python difflib)', () => {
  it('matches difflib for a classic example', () => {
    // difflib.SequenceMatcher(None, "qabxcd", "abycdf").get_opcodes()
    expect(getOpcodes([...'qabxcd'], [...'abycdf'])).toEqual([
      ['delete', 0, 1, 0, 0],
      ['equal', 1, 3, 0, 2],
      ['replace', 3, 4, 2, 3],
      ['equal', 4, 6, 3, 5],
      ['insert', 6, 6, 5, 6],
    ]);
  });
});

describe('compareAnswer (typeanswer.rs)', () => {
  it('shows the expected answer when nothing was typed', () => {
    expect(compareAnswer('a < b', '')).toBe('<code id=typeans>a &lt; b</code>');
  });

  it('marks a correct answer good', () => {
    expect(compareAnswer('<b>hello</b>', 'hello')).toBe(
      '<code id=typeans><span class=typeGood>hello</span></code>',
    );
  });

  it('diffs a wrong answer', () => {
    expect(compareAnswer('ab', 'ac')).toBe(
      '<code id=typeans><span class=typeGood>a</span><span class=typeBad>c</span><br><span id=typearrow>&darr;</span><br><span class=typeGood>a</span><span class=typeMissed>b</span></code>',
    );
  });

  it('matches typeanswer.rs incorrect_input_is_not_collapsed and correct_input_is_escaped', () => {
    expect(compareAnswer('123', '1123')).toBe(
      '<code id=typeans><span class=typeBad>1</span><span class=typeGood>123</span><br><span id=typearrow>&darr;</span><br><span class=typeGood>123</span></code>',
    );
    expect(compareAnswer('source &lt;dir&gt;/bin/activate', 'source <dir>/bin/activate')).toBe(
      '<code id=typeans><span class=typeGood>source &lt;dir&gt;/bin/activate</span></code>',
    );
  });

  it('matches typeanswer.rs missed_chars tests', () => {
    expect(compareAnswer('1', '23')).toContain(
      '<code id=typeans><span class=typeBad>23</span><br>',
    );
    expect(compareAnswer('12', '1')).toContain(
      '<span class=typeGood>1</span><span class=typeMissed>-</span><br>',
    );
    expect(compareAnswer('нос', 'нс')).toContain(
      '<span class=typeGood>н</span><span class=typeMissed>-</span><span class=typeGood>с</span><br>',
    );
    expect(compareAnswer('쓰다듬다', '스다뜸다')).toContain(
      '<span class=typeBad>스</span><span class=typeGood>다</span><span class=typeBad>뜸</span><span class=typeGood>다</span><br>',
    );
  });

  it('matches typeanswer.rs tokens test', () => {
    const html = compareAnswer('¿Y ahora qué vamos a hacer?', 'y ahora qe vamosa hacer');
    const [typed, expected] = html.split('<br><span id=typearrow>&darr;</span><br>');
    expect(typed).toBe(
      '<code id=typeans><span class=typeBad>y</span><span class=typeGood> ahora q</span><span class=typeBad>e</span><span class=typeGood> vamos</span><span class=typeMissed>-</span><span class=typeGood>a hacer</span><span class=typeMissed>-</span>',
    );
    expect(expected).toBe(
      '<span class=typeMissed>¿Y</span><span class=typeGood> ahora q</span><span class=typeMissed>ué</span><span class=typeGood> vamos</span><span class=typeMissed> </span><span class=typeGood>a hacer</span><span class=typeMissed>?</span></code>',
    );
  });

  it('marks missing characters with dashes', () => {
    expect(compareAnswer('abc', 'ac')).toContain('<span class=typeMissed>-</span>');
  });

  it('ignores case with ci', () => {
    expect(compareAnswer('Hello', 'hello', true, true)).toContain('typeGood>Hello<');
  });

  it('ignores combining marks with nc but shows them in the expected line', () => {
    expect(compareAnswer('café', 'cafe', false)).toBe(
      '<code id=typeans><span class=typeGood>café</span></code>',
    );
  });

  it('turns line breaks into spaces and strips sound tags', () => {
    expect(compareAnswer('a<br>b[sound:x.mp3]', 'a b')).toContain('typeGood>a b<');
  });
});

describe('type answer placeholders', () => {
  it('resolves the expected field and modifiers', () => {
    expect(findTypeAnswer('x [[type:nc:Back]]', { Back: 'b' }, 0).spec).toEqual({
      expected: 'b',
      combining: false,
      ignoreCase: false,
      field: 'Back',
    });
    expect(
      findTypeAnswer('[[type:cloze:Text]]', { Text: '{{c1::a}} {{c2::b}}' }, 1).spec?.expected,
    ).toBe('b');
    expect(findTypeAnswer('[[type:Nope]]', {}, 0).warning).toMatch(/unknown field Nope/);
  });

  it('puts one input on the question and the comparison on the answer', () => {
    expect(questionWithInput('[[type:A]][[type:A]]', true).match(/id="typeans"/g)).toHaveLength(1);
    expect(questionWithInput('[[type:A]]', false)).toBe('');
    const spec = { expected: 'x', combining: true, ignoreCase: false };
    expect(answerWithComparison('Q<hr>[[type:A]]', spec, 'x')).toBe(
      'Q<hr><code id=typeans><span class=typeGood>x</span></code>',
    );
  });
});

describe('extractAvTags (card_rendering av_extracting)', () => {
  it('extracts sound and tts tags', () => {
    const { html, tags } = extractAvTags(
      'foo [sound:bar.mp3] baz [anki:tts lang=en_US][...][/anki:tts]',
      'q',
    );
    expect(html).toMatch(
      /^foo <button[^>]+data-av="q:0"[^>]*>.*<\/button> baz <button[^>]+data-av="q:1"/,
    );
    expect(tags).toEqual([
      { type: 'sound', filename: 'bar.mp3' },
      { type: 'tts', text: 'blank', lang: 'en_US', voices: [], speed: 1 },
    ]);
  });

  it('parses tts options', () => {
    const { tags } = extractAvTags(
      '[anki:tts lang=ja_JP voices=Alice,Bob speed=0.5]<b>犬</b>[/anki:tts]',
      'a',
    );
    expect(tags[0]).toEqual({
      type: 'tts',
      text: '犬',
      lang: 'ja_JP',
      voices: ['Alice', 'Bob'],
      speed: 0.5,
    });
  });

  it('reports a missing lang', () => {
    expect(extractAvTags('[anki:tts]foo[/anki:tts]', 'q').html).toBe(
      '[anki:tts: lang option not set]',
    );
  });
});
