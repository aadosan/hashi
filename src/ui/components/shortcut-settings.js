/**
 * Settings > Keyboard shortcuts: one row per Study action with its key. A
 * click on the key records the next key press (Esc cancels, Backspace / Delete
 * removes the key); a key taken from another action swaps with it.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { listGroup, row, linkRow } from './form-rows.js';
import { toast } from './toast.js';
import {
  SHORTCUTS,
  keyLabel,
  keyOf,
  resetShortcuts,
  setShortcut,
  shortcutKeys,
} from '../shortcuts.js';

const t = strings.settings;

/** @typedef {import('../shortcuts.js').ShortcutAction} ShortcutAction */

/** @param {ShortcutAction} action */
function actionLabel(action) {
  const s = strings.study;
  const ai = strings.ai;
  /** @type {Record<ShortcutAction, string>} */
  const labels = {
    showAnswer: `${s.showAnswer} / ${s.good}`,
    again: s.again,
    hard: s.hard,
    good: s.good,
    easy: s.easy,
    voiceF: strings.tts.voices.f,
    voiceM: strings.tts.voices.m,
    pron: strings.pron.check,
    ai: ai.open,
    explain: ai.explain,
    examples: ai.examples,
    kanji: ai.kanji,
    grammar: ai.grammar,
    improve: ai.improve,
    edit: strings.common.edit,
    suspend: s.suspend,
    bury: s.bury,
    nextDeck: t.shortcutNextDeck,
  };
  return labels[action];
}

export function shortcutSettings() {
  const group = h('div');
  /** The key button waiting for a key press, with its listener. */
  /** @type {(() => void) | null} */
  let stopRecording = null;

  const render = () => {
    stopRecording?.();
    const keys = shortcutKeys();
    mount(
      group,
      listGroup(
        t.shortcuts,
        [
          .../** @type {ShortcutAction[]} */ (Object.keys(SHORTCUTS)).map((action) =>
            row({
              label: actionLabel(action),
              control: keyButton(action, keys[action]),
            }),
          ),
          linkRow({
            label: t.shortcutsReset,
            onClick: () => {
              resetShortcuts();
              render();
            },
          }),
        ],
        { footer: t.shortcutsHint },
      ),
    );
  };

  /**
   * @param {ShortcutAction} action
   * @param {string} key
   */
  const keyButton = (action, key) => {
    const label = () => (key ? keyLabel(key, t.shortcutSpace) : t.shortcutNone);
    const b = /** @type {HTMLButtonElement} */ (
      h('button', { type: 'button', class: 'kbd-btn', 'aria-label': actionLabel(action) }, label())
    );
    b.addEventListener('click', () => {
      stopRecording?.();
      b.classList.add('recording');
      b.textContent = t.shortcutPress;
      /** @param {KeyboardEvent} e */
      const onKey = (e) => {
        if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') return stop();
        const next = e.key === 'Backspace' || e.key === 'Delete' ? '' : keyOf(e);
        if (next === null) return; // Enter, Tab, Ctrl combinations stay fixed
        const other = setShortcut(action, next);
        render();
        if (other)
          toast(
            t.shortcutSwapped(
              actionLabel(other),
              shortcutKeys()[other]
                ? keyLabel(shortcutKeys()[other], t.shortcutSpace)
                : t.shortcutNone,
            ),
          );
      };
      const stop = () => {
        document.removeEventListener('keydown', onKey, true);
        b.removeEventListener('blur', stop);
        b.classList.remove('recording');
        b.textContent = label();
        stopRecording = null;
      };
      document.addEventListener('keydown', onKey, true);
      b.addEventListener('blur', stop);
      stopRecording = stop;
    });
    return b;
  };

  render();
  return group;
}
