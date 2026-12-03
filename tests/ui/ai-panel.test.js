// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createAiPanel, defaultSaveField } from '../../src/ui/components/ai-panel.js';
import { AiError } from '../../src/services/ai.js';
import { strings } from '../../src/strings/index.js';

const t = strings.ai;
const context = /** @type {const} */ ({ deck: 'D', kind: 'Basic', language: 'EN', fields: [] });
const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * @param {Partial<import('../../src/services/ai.js').AiService>} ai
 * @param {{fields?: {name: string, value: string}[], editable?: boolean, leech?: boolean, autoImprove?: boolean, study?: 'ja' | 'pl' | 'en'}} [o]
 */
function mountPanel(ai, o = {}) {
  /** @type {[number, string][]} */
  const saved = [];
  const panel = createAiPanel({
    ai: /** @type {any} */ ({ available: true, ...ai }),
    getContext: () => ({ ...context, fields: o.fields ?? [] }),
    noteId: 1,
    editable: o.editable,
    leech: o.leech,
    autoImprove: o.autoImprove,
    studyLanguage: o.study ? () => /** @type {any} */ (o.study) : undefined,
    fieldNames: ['Front', 'Back'],
    onSave: (i, html) => {
      saved.push([i, html]);
    },
  });
  document.body.replaceChildren(panel);
  /** @param {string} label */
  const button = (label) =>
    /** @type {HTMLButtonElement} */ (
      [...panel.querySelectorAll('button')].find((b) => b.textContent === label)
    );
  return { panel, saved, button };
}

describe('AI panel', () => {
  it('shows a preset answer as sanitized markdown and saves it to the chosen field', async () => {
    const { panel, saved, button } = mountPanel({
      preset: async () => ({ markdown: '**bold** <img src=x onerror=alert(1)>', cached: true }),
    });
    button(t.explain).click();
    await flush();
    const answer = /** @type {HTMLElement} */ (panel.querySelector('.ai-answer'));
    expect(answer.querySelector('strong')?.textContent).toBe('bold');
    expect(answer.innerHTML).not.toContain('onerror');
    expect(panel.textContent).toContain(t.cached);
    button(t.save).click();
    await flush();
    expect(saved).toHaveLength(1);
    expect(saved[0][0]).toBe(1); // Back: no notes-like field
    expect(saved[0][1]).toContain('<strong>bold</strong>');
  });

  it('offers "Improve this card" first, only for leeches, and can run it at once', async () => {
    /** @type {string[]} */
    const asked = [];
    const preset = async (/** @type {string} */ action) => {
      asked.push(action);
      return { markdown: 'better', cached: false };
    };
    expect(mountPanel({ preset }).button(t.improve).hidden).toBe(true);
    const { panel } = mountPanel({ preset }, { leech: true, autoImprove: true });
    const chips = [...panel.querySelectorAll('.chat-chip')];
    expect(chips[0].textContent).toBe(t.improve);
    expect(/** @type {HTMLElement} */ (chips[0]).hidden).toBe(false);
    await flush();
    expect(asked).toEqual(['improve']);
    expect(panel.querySelector('.ai-answer')?.textContent).toContain('better');
  });

  it('saves to a notes-like field by default, else the last field', () => {
    expect(defaultSaveField(['Japanese', 'English', 'Notes', 'Sort'])).toBe(2);
    expect(defaultSaveField(['Text', 'Back Extra'])).toBe(1);
    expect(defaultSaveField(['Front', 'Back'])).toBe(1);
    expect(defaultSaveField(['A', 'B', 'C'])).toBe(2);
  });

  it('keeps a multi-turn conversation for free questions', async () => {
    /** @type {any[]} */
    const asked = [];
    const { panel } = mountPanel({
      ask: async (_ctx, turns) => {
        asked.push(turns);
        return { markdown: `answer ${turns.length}`, model: 'gemini-3.6-flash' };
      },
    });
    const q = /** @type {HTMLTextAreaElement} */ (panel.querySelector('textarea'));
    const form = /** @type {HTMLFormElement} */ (panel.querySelector('form'));
    q.value = 'first?';
    form.requestSubmit();
    await flush();
    q.value = 'second?';
    form.requestSubmit();
    await flush();
    expect(asked[1].map((/** @type {any} */ x) => x.role)).toEqual(['user', 'model', 'user']);
    expect(panel.querySelectorAll('.ai-answer')).toHaveLength(2);
  });

  it('offers the presets of the studied language', () => {
    const shown = (/** @type {any} */ study) => {
      const { panel } = mountPanel({}, { study, fields: [{ name: 'Front', value: '猫' }] });
      return [...panel.querySelectorAll('.chat-chip')]
        .filter((b) => !(/** @type {HTMLElement} */ (b).hidden))
        .map((b) => b.textContent);
    };
    expect(shown('pl')).toEqual([t.explain, t.examples, t.grammar]);
    expect(shown(undefined)).toEqual([t.explain, t.examples, t.kanji]);
  });

  it('offers the kanji breakdown only for cards with kanji, always in the editor', async () => {
    /** @type {string[]} */
    const actions = [];
    const preset = async (/** @type {any} */ action) => {
      actions.push(action);
      return { markdown: 'x', cached: false };
    };
    expect(mountPanel({ preset }).button(t.kanji).hidden).toBe(true);

    const withKanji = mountPanel({ preset }, { fields: [{ name: 'Front', value: '勉強' }] });
    expect(withKanji.button(t.kanji).hidden).toBe(false);
    withKanji.button(t.kanji).click();
    await flush();
    expect(actions).toEqual(['kanji']);

    // editor with no kanji yet: visible, explains instead of calling the model
    const editor = mountPanel({ preset }, { editable: true });
    expect(editor.button(t.kanji).hidden).toBe(false);
    editor.button(t.kanji).click();
    await flush();
    expect(actions).toEqual(['kanji']);
    expect(editor.panel.querySelector('.ai-status')?.textContent).toBe(t.noKanji);
  });

  it('shows a clear message when the request fails', async () => {
    const { panel, button } = mountPanel({
      preset: async () => {
        throw new AiError('rate_limited');
      },
    });
    button(t.examples).click();
    await flush();
    const status = /** @type {HTMLElement} */ (panel.querySelector('.ai-status'));
    expect(status.textContent).toBe(t.errors.rate_limited + t.retry);
    // the error offers to try again
    expect(status.querySelector('button')?.textContent).toBe(t.retry);
  });

  it('names the model that answered, and says when the preferred one did not answer', async () => {
    const { panel, button } = mountPanel({
      preset: async () => ({
        markdown: 'x',
        cached: false,
        model: 'gemini-3.5-flash-lite',
        fallback: true,
      }),
    });
    button(t.explain).click();
    await flush();
    expect(panel.querySelector('.ai-model')?.textContent).toBe(
      t.answeredByFallback('Gemini 3.5 Flash Lite'),
    );
  });
});
