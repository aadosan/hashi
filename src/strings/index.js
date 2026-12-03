/**
 * UI language. Chosen per device (localStorage) because the text is needed before
 * storage and sync start; modules read `strings` when they load, so a change
 * takes effect after a reload.
 */
import { strings as en } from './en.js';
import { strings as pl } from './pl.js';
import { strings as ja } from './ja.js';

/** @typedef {'en' | 'pl' | 'ja'} UiLanguage */

/** Options for the settings select, each in its own language. */
export const UI_LANGUAGES = /** @type {{value: UiLanguage, label: string}[]} */ ([
  { value: 'en', label: 'English' },
  { value: 'pl', label: 'Polski' },
  { value: 'ja', label: '日本語' },
]);

const KEY = 'uiLanguage';
const TABLES = { en, pl, ja };

/** @returns {UiLanguage} */
function readLanguage() {
  try {
    const value = globalThis.localStorage?.getItem(KEY);
    if (value === 'en' || value === 'pl' || value === 'ja') return value;
  } catch {
    // storage blocked (private mode): English
  }
  return 'en';
}

/** Whether the language was chosen on this device (first run: asked before the guide). */
export function uiLanguageChosen() {
  try {
    return globalThis.localStorage?.getItem(KEY) != null;
  } catch {
    return true; // nothing could be saved: do not ask on every start
  }
}

/** @param {UiLanguage} value */
export function saveUiLanguage(value) {
  try {
    globalThis.localStorage?.setItem(KEY, value);
  } catch {
    // not saved; the current language stays
  }
}

export const uiLanguage = readLanguage();
/** BCP 47 tag for Intl date and number formatting. */
export const locale = uiLanguage;
export const strings = TABLES[uiLanguage];
/**
 * The text of another language, for the first-run language choice (its card
 * speaks the language being picked).
 * @param {UiLanguage} lang
 */
export const stringsFor = (lang) => TABLES[lang];

if (typeof document !== 'undefined') document.documentElement.lang = uiLanguage;
