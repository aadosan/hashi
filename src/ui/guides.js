/**
 * First-run guides (Settings > Guide shows them again). Each screen has its
 * own short guide, shown the first time the screen has what it explains: the
 * deck list, a card's question, a card's answer, Add, Library, Settings. A
 * guide counts as seen once finished or skipped (per device, pref
 * `guide.<id>`). Steps whose element is not on screen are left out.
 */
import { readPref, writePref } from './dom.js';
import {
  strings,
  saveUiLanguage,
  UI_LANGUAGES,
  uiLanguage,
  uiLanguageChosen,
  stringsFor,
} from '../strings/index.js';
import { askChoice, closeGuide, findTarget, guideOpen, runGuide } from './components/guide.js';
import { hasKeyboard, shortcutKeys, keyLabel } from './shortcuts.js';
import { ensureTutorialDeck, isNewUser, tutorialDeckId } from './tutorial.js';
import { STUDY_LANGUAGES } from '../core/lang/languages.js';

/** @typedef {import('./components/guide.js').GuideStep} GuideStep */

/**
 * A settings group by its title.
 * @param {string} title
 */
const group = (title) => () =>
  [...document.querySelectorAll('.settings .list-group')].find(
    (g) => g.querySelector(':scope > .group-title')?.textContent === title,
  ) ?? null;

/**
 * @typedef {object} Guide
 * @property {string} id
 * @property {(path: string) => boolean} route
 * @property {string} anchor  shown once this is on screen
 * @property {() => (GuideStep | false)[]} steps
 */

/** @type {Guide[]} */
export const GUIDES = [
  {
    id: 'decks',
    route: (p) => p === '/',
    anchor: '.decks .deck-row, .decks .empty-state',
    steps: () => {
      const g = strings.guide.decks;
      return [
        // the app as a whole first: the tabs, in the bar's order
        { ...g.welcome },
        { ...g.nav, target: '.nav' },
        { ...g.decksTab, target: '.nav a[href="/"]' },
        { ...g.study, target: '.nav a[href="/study"]' },
        { ...g.library, target: '.nav a[href="/library"]' },
        { ...g.add, target: '.nav a[href="/add"]' },
        { ...g.settings, target: '.nav a[href="/settings"]' },
        { ...g.sync, target: '.sync-indicator' },
        // then this screen
        { ...g.empty, target: '.decks .empty-state' },
        { ...g.counts, target: '.decks .deck-row .deck-counts' },
        { ...g.open, target: '.decks .deck-row .deck-name' },
        { ...g.menu, target: '.decks .deck-row .row-menu' },
        { ...g.header, target: '.decks .header-actions' },
        // a new user: the practice deck next, gone once its cards are done
        tutorialDeckId() === undefined
          ? { ...g.done }
          : { ...strings.guide.tutorial.done, target: tutorialRow },
      ];
    },
  },
  {
    id: 'question',
    route: (p) => p.startsWith('/study'),
    anchor: '.study .answer-bar .btn.wide',
    steps: () => {
      const g = strings.guide.question;
      return [
        { ...g.card, target: '.study .card-host' },
        { ...g.counts, target: '.study .study-header .deck-counts' },
        { ...g.show, target: '.study .answer-bar .btn.wide' },
        { ...g.menu, target: '.study .study-menu' },
      ];
    },
  },
  {
    id: 'answer',
    route: (p) => p.startsWith('/study'),
    anchor: '.study .rating-buttons',
    steps: () => {
      const g = strings.guide.answer;
      const k = shortcutKeys();
      const key = (/** @type {string} */ v) =>
        v ? keyLabel(v, strings.settings.shortcutSpace) : '—';
      return [
        { ...g.rate, target: '.study .rating-buttons' },
        { ...g.ai, target: '.study .ai-toggle' },
        // phones and tablets without a keyboard: no shortcuts
        hasKeyboard() && {
          title: g.keys.title,
          body: g.keys.body(
            [k.again, k.hard, k.good, k.easy].map(key).join(' '),
            key(k.showAnswer),
            key(k.ai),
          ),
        },
      ];
    },
  },
  {
    // the first card with pronunciation (practice cards have none)
    id: 'voice',
    route: (p) => p.startsWith('/study'),
    anchor: '.study .answer-tools .speak, .study .pron-btn',
    steps: () => {
      const g = strings.guide.answer;
      return [
        { ...g.speak, target: '.study .answer-tools .speak' },
        { ...g.pron, target: '.study .pron-btn' },
      ];
    },
  },
  {
    id: 'add',
    route: (p) => p === '/add',
    anchor: '.editor-grid',
    steps: () => {
      const g = strings.guide.add;
      return [
        { ...g.ai, target: '.ai-add' },
        { ...g.kind, target: '.editor-main > .list-group' },
        { ...g.fields, target: '.editor-fields' },
        { ...g.preview, target: '.editor-preview' },
        { ...g.save, target: '.editor-save' },
      ];
    },
  },
  {
    id: 'library',
    route: (p) => p === '/library',
    anchor: '.library .library-toolbar',
    steps: () => {
      const g = strings.guide.library;
      return [
        { ...g.search, target: '.library .search' },
        { ...g.filters, target: '.library .chips' },
        { ...g.table, target: '.library .table-box' },
      ];
    },
  },
  {
    id: 'settings',
    route: (p) => p === '/settings',
    anchor: '.settings .list-group',
    steps: () => {
      const g = strings.guide.settings;
      const s = strings.settings;
      return [
        { ...g.language, target: group(s.studyLanguage) },
        { ...g.reminders, target: group(strings.reminders.title) },
        { ...g.audio, target: group(s.audio) },
        { ...g.ai, target: group(s.ai) },
        { ...g.again, target: group(strings.guide.title) },
      ];
    },
  },
];

/** @param {string} id */
const seen = (id) => readPref(`guide.${id}`, false) === true;

/** Shows every guide again, from the deck list. */
export function resetGuides() {
  for (const g of GUIDES) writePref(`guide.${g.id}`, false);
}

/**
 * A new user: what they study (account setting: pronunciation, the assistant,
 * "Add with AI" follow it), then the practice deck.
 * @param {import('../services/collection.js').CollectionService} col
 * @returns {Promise<boolean>}  true when the practice deck was created
 */
async function firstRun(col) {
  if (!(await isNewUser(col))) return false;
  const { studyLanguage } = await col.getSettings();
  const t = strings.guide.studyLanguage;
  const name = (/** @type {string} */ s) => s.charAt(0).toUpperCase() + s.slice(1);
  const lang = await askChoice({
    options: STUDY_LANGUAGES.map((l) => ({
      value: l,
      label: name(strings.settings.studyLanguages[l]),
      // the language's own name: 日本語, Polski, English
      hint: UI_LANGUAGES.find((u) => u.value === l)?.label,
    })),
    current: studyLanguage,
    text: () => t,
  });
  if (lang !== studyLanguage) await col.updateSettings({ studyLanguage: lang });
  return ensureTutorialDeck(col);
}

/** The practice deck's row on the deck list. */
const tutorialRow = () =>
  [...document.querySelectorAll('.decks .deck-row')].find(
    (r) => r.querySelector('.deck-name')?.textContent === strings.guide.tutorial.deck,
  ) ?? null;

/**
 * Watches the screen and starts a guide not seen yet once its screen shows
 * what it explains. A new user gets the practice deck before the first guide.
 * @param {HTMLElement} outlet
 * @param {{col: import('../services/collection.js').CollectionService, refresh: () => void, ready: () => boolean}} app
 */
export function watchGuides(outlet, app) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let busy = false;
  const check = () => {
    if (guideOpen() || busy) return;
    const path = location.pathname;
    const guide = GUIDES.find(
      (g) => !seen(g.id) && g.route(path) && findTarget({ title: '', body: '', target: g.anchor }),
    );
    if (!guide) return;
    // first run: the interface language before any guide (a new one reloads the app)
    if (!uiLanguageChosen()) {
      askChoice({
        options: UI_LANGUAGES.map((l) => ({ ...l, hint: stringsFor(l.value).guide.language.hint })),
        current: uiLanguage,
        text: (lang) => stringsFor(lang).guide.language,
      }).then((lang) => {
        saveUiLanguage(lang);
        if (lang !== uiLanguage) location.reload();
        else schedule();
      });
      return;
    }
    if (guide.id === 'decks') {
      if (!app.ready()) {
        // checked again once the first pull is in
        timer = setTimeout(check, 2000);
        return;
      }
      busy = true;
      firstRun(app.col)
        .then((created) => {
          busy = false;
          // the deck list shows it, and the guide starts once it is there
          if (created) app.refresh();
          else start(guide, path);
        })
        .catch((e) => {
          busy = false;
          console.warn('[guide] practice deck', e);
          start(guide, path);
        });
      return;
    }
    start(guide, path);
  };
  /** @param {Guide} guide @param {string} path */
  const start = (guide, path) => {
    if (guideOpen()) return;
    runGuide(guide.steps()).then(() => {
      // left by changing the screen: shown again next time
      if (location.pathname === path) writePref(`guide.${guide.id}`, true);
      schedule();
    });
  };
  // the screen settles first (data loads, fonts, the card renders)
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(check, 600);
  };
  new MutationObserver(schedule).observe(outlet, { childList: true, subtree: true });
  schedule();
}

/** A new screen: the guide of the old one goes. */
export function leaveGuides() {
  closeGuide();
}
