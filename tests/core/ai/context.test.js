import { describe, expect, it } from 'vitest';
import { buildContext, cacheKeySource, fieldText, kanjiIn } from '../../../src/core/ai/context.js';
import { answerText, geminiRequest, parseAiRequest } from '../../../src/core/ai/prompt.js';

const ctx = buildContext({
  deck: 'Japanese::N5',
  kind: 'Basic',
  fieldNames: ['Front', 'Back', 'Audio'],
  fieldValues: [
    '<b>食べる</b>&nbsp;[sound:taberu.mp3]',
    'to eat<br>(ichidan)',
    '<img src="x.png">',
  ],
  language: 'PL',
});

describe('AI context', () => {
  it('sends plain text without HTML, media or empty fields', () => {
    expect(ctx.fields).toEqual([
      { name: 'Front', value: '食べる' },
      { name: 'Back', value: 'to eat\n(ichidan)' },
    ]);
    expect(fieldText('<div>a</div><div>b</div>')).toBe('a\nb');
  });

  it('lists the distinct kanji of the card, without iteration marks', () => {
    expect(kanjiIn(ctx)).toEqual(['食']);
    const fields = [
      { name: 'Front', value: '人々の勉強' },
      { name: 'Back', value: 'study 勉 〇' },
    ];
    expect(kanjiIn({ ...ctx, fields })).toEqual(['人', '勉', '強']);
    expect(kanjiIn({ ...ctx, fields: [{ name: 'Front', value: 'たべる eat' }] })).toEqual([]);
  });

  it('cache key changes with action, language and field content', () => {
    const base = cacheKeySource(1, 'explain', ctx);
    expect(cacheKeySource(1, 'examples', ctx)).not.toBe(base);
    expect(cacheKeySource(1, 'kanji', ctx)).not.toBe(base);
    expect(cacheKeySource(1, 'explain', { ...ctx, language: 'EN' })).not.toBe(base);
    expect(
      cacheKeySource(1, 'explain', { ...ctx, fields: [{ name: 'Front', value: 'x' }] }),
    ).not.toBe(base);
    expect(cacheKeySource(1, 'explain', ctx)).toBe(base);
    // a changed preset prompt has a new version in the key
    expect(cacheKeySource(1, 'kanji', ctx)).toContain('"kanji@2"');
    expect(cacheKeySource(1, 'examples', ctx)).toContain('"examples@2"');
  });
});

describe('Gemini request', () => {
  it('puts the card in the system instruction and the action as the user turn', () => {
    const body = geminiRequest('explain', ctx, []);
    expect(body.systemInstruction.parts[0].text).toContain('Front: 食べる');
    expect(body.systemInstruction.parts[0].text).toContain('Polish');
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0].role).toBe('user');
  });

  it('asks for the meaning and readings of each kanji', () => {
    const body = geminiRequest('kanji', ctx, []);
    expect(body.contents[0].parts[0].text).toMatch(/kanji.*on'yomi.*kun'yomi/s);
    expect(parseAiRequest({ action: 'kanji', context: ctx }).ok).toBe(true);
  });

  it('sends the conversation for a free question', () => {
    /** @type {import('../../../src/core/ai/prompt.js').AiTurn[]} */
    const turns = [
      { role: 'user', text: 'Is it formal?' },
      { role: 'model', text: 'Neutral.' },
      { role: 'user', text: 'And the past tense?' },
    ];
    const body = geminiRequest('ask', ctx, turns);
    expect(body.contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
  });

  it('validates untrusted bodies', () => {
    expect(parseAiRequest({ action: 'explain', context: ctx }).ok).toBe(true);
    expect(parseAiRequest({ action: 'hack', context: ctx }).ok).toBe(false);
    expect(parseAiRequest({ action: 'explain', context: { ...ctx, language: 'DE' } }).ok).toBe(
      false,
    );
    // a question must end with a user turn
    expect(
      parseAiRequest({ action: 'ask', context: ctx, turns: [{ role: 'model', text: 'x' }] }).ok,
    ).toBe(false);
    expect(
      parseAiRequest({
        action: 'ask',
        context: ctx,
        turns: [{ role: 'user', text: 'x'.repeat(5000) }],
      }).ok,
    ).toBe(false);
  });

  it('reads the answer text, skipping thought parts', () => {
    const data = {
      candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: ' **Hi** ' }] } }],
    };
    expect(answerText(data)).toBe('**Hi**');
    expect(answerText({ candidates: [] })).toBeNull();
  });
});

describe('study languages', () => {
  const base = {
    deck: 'Polski',
    kind: 'Polski — słówko',
    fieldNames: ['Polish', 'Japanese'],
    fieldValues: ['kot', '猫'],
    language: /** @type {const} */ ('JA'),
  };

  it('keeps Japanese cache keys and separates other languages', () => {
    const ja = buildContext(base);
    expect(ja.study).toBeUndefined();
    expect(buildContext({ ...base, study: 'ja' })).toEqual(ja);
    const pl = buildContext({ ...base, study: 'pl' });
    expect(cacheKeySource(1, 'explain', pl)).not.toBe(cacheKeySource(1, 'explain', ja));
    expect(cacheKeySource(1, 'explain', ja)).toBe(
      JSON.stringify([
        1,
        'explain',
        'JA',
        [
          ['Polish', 'kot'],
          ['Japanese', '猫'],
        ],
      ]),
    );
  });

  it('asks for Polish forms and two-line examples, and names the studied language', () => {
    const ctx = buildContext({ ...base, study: 'pl' });
    const grammar = geminiRequest('grammar', ctx, []);
    expect(grammar.contents[0].parts[0].text).toMatch(/Mianownik/);
    expect(grammar.systemInstruction.parts[0].text).toMatch(/studying Polish/);
    const examples = geminiRequest('examples', ctx, []).contents[0].parts[0].text;
    expect(examples).toMatch(/in Polish/);
    expect(examples).not.toMatch(/romaji/);
    // Japanese keeps its prompts
    const ja = geminiRequest('examples', buildContext(base), []);
    expect(ja.contents[0].parts[0].text).toMatch(/romaji/);
    expect(ja.systemInstruction.parts[0].text).not.toMatch(/studying/);
  });

  it('validates the studied language of a request', () => {
    const context = buildContext({ ...base, study: 'en' });
    const ok = parseAiRequest({ action: 'grammar', context });
    expect(ok.ok && ok.context.study).toBe('en');
    expect(parseAiRequest({ action: 'grammar', context: { ...context, study: 'xx' } }).ok).toBe(
      false,
    );
  });
});

describe('pronunciation in katakana', () => {
  const base = {
    deck: 'Polski',
    kind: 'Basic',
    fieldNames: ['Word'],
    fieldValues: ['kot'],
    language: /** @type {const} */ ('JA'),
  };

  it('asks for katakana after the studied language, only when it is not Japanese', () => {
    const ctx = buildContext({ ...base, study: 'pl', katakana: true });
    expect(ctx.katakana).toBe(true);
    expect(geminiRequest('explain', ctx, []).systemInstruction.parts[0].text).toMatch(/katakana/);
    const off = buildContext({ ...base, study: 'pl', katakana: false });
    expect(geminiRequest('explain', off, []).systemInstruction.parts[0].text).not.toMatch(
      /katakana|undefined|false/,
    );
    expect(buildContext({ ...base, katakana: true }).katakana).toBeUndefined();
    expect(cacheKeySource(1, 'explain', ctx)).not.toBe(cacheKeySource(1, 'explain', off));
    const parsed = parseAiRequest({
      action: 'ask',
      context: ctx,
      turns: [{ role: 'user', text: 'jak?' }],
    });
    expect(parsed.ok && parsed.context.katakana).toBe(true);
  });
});

describe('typed answer', () => {
  const base = {
    deck: 'D',
    kind: 'Typing',
    fieldNames: ['Front', 'Back'],
    fieldValues: ['to eat', '食べる'],
    language: /** @type {const} */ ('PL'),
  };
  const spec = { field: 'Back', expected: '<b>食べる</b>' };
  const system = (/** @type {any} */ c) =>
    geminiRequest('explain', c, []).systemInstruction.parts[0].text;

  it('tells the assistant the checked field, the expected answer and what the learner typed', () => {
    const typed = buildContext({ ...base, typeAnswer: { ...spec, typed: '  たべる ' } });
    expect(typed.typeAnswer).toEqual({ field: 'Back', expected: '食べる', typed: 'たべる' });
    const text = system(typed);
    expect(text).toContain('It checks the field "Back"; the expected answer is:\n食べる');
    expect(text).toContain(
      'The learner typed (compare it with the expected answer when relevant):\nたべる',
    );
    expect(cacheKeySource(1, 'explain', typed)).not.toBe(
      cacheKeySource(1, 'explain', buildContext({ ...base, typeAnswer: { ...spec, typed: 'x' } })),
    );
  });

  it('says when nothing was typed', () => {
    const empty = buildContext({ ...base, typeAnswer: { ...spec, typed: '  ' } });
    expect(system(empty)).toContain('The learner typed nothing.');
  });

  it('says nothing about typing on other cards', () => {
    const plain = buildContext(base);
    expect(plain).not.toHaveProperty('typeAnswer');
    expect(system(plain)).not.toContain('type the answer');
  });

  it('keeps it through request validation and rejects bad values', () => {
    const context = buildContext({ ...base, typeAnswer: { ...spec, typed: '' } });
    const ok = parseAiRequest({ action: 'explain', context });
    expect(ok.ok && ok.context.typeAnswer).toEqual({
      field: 'Back',
      expected: '食べる',
      typed: '',
    });
    const bad = { ...context, typeAnswer: { field: 'Back', expected: 'x', typed: 5 } };
    expect(parseAiRequest({ action: 'explain', context: bad }).ok).toBe(false);
  });
});
