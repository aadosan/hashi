/**
 * Study keyboard shortcuts, changeable per device (Settings > Keyboard shortcuts).
 * A key is stored as `e.key` lowercased for letters, with "Shift+" when Shift is
 * part of it ("r", "Shift+r"); other keys as `e.key` ("1", "@", " "), so Caps
 * Lock does not matter and characters typed with Shift ("@") need no prefix.
 * Ctrl combinations (undo, delete, flags) and Enter (show answer / Good / next
 * deck) are fixed.
 */
import { h, readPref, writePref, isImeKey } from './dom.js';

const PREF = 'shortcuts';

/** Actions in the order Settings lists them, with their default keys. */
export const SHORTCUTS = /** @type {const} */ ({
  showAnswer: ' ',
  again: '1',
  hard: '2',
  good: '3',
  easy: '4',
  voiceF: 'r',
  voiceM: 'Shift+r',
  pron: 'v',
  ai: 'a',
  explain: 'x',
  examples: 'm',
  kanji: 'k',
  grammar: 'g',
  improve: 'i',
  edit: 'e',
  suspend: '@',
  bury: '-',
  nextDeck: 'n',
});

/** @typedef {keyof typeof SHORTCUTS} ShortcutAction */

/**
 * Whether this device is likely used with a keyboard: a mouse or trackpad
 * (phones and tablets without one have a coarse pointer and no hover).
 * Settings and the guide leave the shortcuts out otherwise.
 */
export function hasKeyboard() {
  try {
    return globalThis.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? true;
  } catch {
    return true;
  }
}

/** @returns {Record<ShortcutAction, string>} */
export function shortcutKeys() {
  /** @type {Partial<Record<ShortcutAction, string>>} */
  const saved = readPref(PREF, {}) ?? {};
  /** @type {any} */
  const keys = { ...SHORTCUTS };
  for (const a of /** @type {ShortcutAction[]} */ (Object.keys(SHORTCUTS)))
    if (typeof saved[a] === 'string') keys[a] = saved[a];
  return keys;
}

/**
 * The stored form of a key press, or null for keys that cannot be a shortcut.
 * @param {KeyboardEvent} e
 */
export function keyOf(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || isImeKey(e)) return null;
  const k = e.key;
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Enter', 'Escape', 'Dead'].includes(k))
    return null;
  if (/^[a-z]$/i.test(k)) return e.shiftKey ? `Shift+${k.toLowerCase()}` : k.toLowerCase();
  return k;
}

/**
 * The action bound to this key press.
 * @param {KeyboardEvent} e
 * @param {Record<ShortcutAction, string>} [keys]
 * @returns {ShortcutAction | null}
 */
export function actionOf(e, keys = shortcutKeys()) {
  const k = keyOf(e);
  if (!k) return null;
  for (const a of /** @type {ShortcutAction[]} */ (Object.keys(keys))) if (keys[a] === k) return a;
  return null;
}

/**
 * Binds a key to an action. An action that had this key gets the action's old
 * key, so no two actions share one. '' leaves the action without a key.
 * @param {ShortcutAction} action
 * @param {string} key
 * @returns {ShortcutAction | null}  the action the key was taken from
 */
export function setShortcut(action, key) {
  const keys = shortcutKeys();
  /** @type {ShortcutAction | null} */
  let other = null;
  if (key)
    for (const a of /** @type {ShortcutAction[]} */ (Object.keys(keys)))
      if (a !== action && keys[a] === key) other = a;
  if (other) keys[other] = keys[action];
  keys[action] = key;
  writePref(PREF, changedOnly(keys));
  return other;
}

export function resetShortcuts() {
  writePref(PREF, {});
}

/** @param {Record<ShortcutAction, string>} keys */
function changedOnly(keys) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const a of /** @type {ShortcutAction[]} */ (Object.keys(keys)))
    if (keys[a] !== SHORTCUTS[a]) out[a] = keys[a];
  return out;
}

/**
 * How a key is shown: "R", "Shift+R", "Space", "@".
 * @param {string} key
 * @param {string} space  the word for the space bar
 */
export function keyLabel(key, space = 'Space') {
  if (key === ' ') return space;
  if (key.startsWith('Shift+')) return `Shift+${key.slice(6).toUpperCase()}`;
  return key.length === 1 ? key.toUpperCase() : key;
}

/**
 * The key in a few characters, for the badge on a button: "R", "⇧R", "␣".
 * @param {string} key
 */
export function shortKeyLabel(key) {
  if (key === ' ') return '␣';
  if (key.startsWith('Shift+')) return `⇧${key.slice(6).toUpperCase()}`;
  return key.length === 1 ? key.toUpperCase() : key.slice(0, 3);
}

/**
 * A small round badge with the action's key, for the corner of a Study button;
 * null on devices without a keyboard or when the action has no key.
 * @param {ShortcutAction} action
 */
export function keyBadge(action) {
  const key = shortcutKeys()[action];
  if (!key || !hasKeyboard()) return null;
  return h('span', { class: 'key-badge', 'aria-hidden': 'true' }, shortKeyLabel(key));
}

/**
 * A button title with the action's key: "Ask AI (A)".
 * @param {string} label
 * @param {ShortcutAction} action
 */
export function withKey(label, action) {
  const key = shortcutKeys()[action];
  return key ? `${label} (${keyLabel(key)})` : label;
}
