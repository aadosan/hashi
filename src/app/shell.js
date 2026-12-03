import { locale, strings } from '../strings/index.js';

/** 24x24 line icons (stroke paths), drawn for the tab bar. */
const ICONS = {
  decks: 'M12 3 3 7.5l9 4.5 9-4.5L12 3Z M3 12l9 4.5 9-4.5 M3 16.5 12 21l9-4.5',
  study: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z M5 17a3 3 0 0 1 3-3h11 M9 8h6',
  library: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15Z M21 21l-5.2-5.2',
  add: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 8v8 M8 12h8',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z',
};

const NAV = [
  { path: '/', label: strings.nav.decks, icon: ICONS.decks },
  { path: '/study', label: strings.nav.study, icon: ICONS.study },
  { path: '/library', label: strings.nav.library, icon: ICONS.library },
  { path: '/add', label: strings.nav.add, icon: ICONS.add },
  { path: '/settings', label: strings.nav.settings, icon: ICONS.settings },
];

const SVG = 'http://www.w3.org/2000/svg';

/** @param {string} d */
function icon(d) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'nav-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/**
 * @typedef {{mode: 'local'} | {mode: 'cloud', online: boolean, connecting?: boolean, pending: number, outdated?: boolean, update?: boolean}} SyncIndicator
 */

/** Fetch the newest service worker (it takes over at once) and reload. */
async function reloadApp() {
  try {
    await (await navigator.serviceWorker?.getRegistration())?.update();
  } catch {
    // offline or no service worker: the reload still helps once it is installed
  }
  location.reload();
}

/**
 * Build the app shell: main outlet, navigation (bottom bar on phone, top on
 * desktop), the build label and the sync indicator (SPEC §9.1: online, offline,
 * pending writes).
 * @param {HTMLElement} root
 */
export function createShell(root) {
  const main = document.createElement('main');
  main.className = 'outlet';

  const nav = document.createElement('nav');
  nav.className = 'nav';
  for (const item of NAV) {
    const a = document.createElement('a');
    a.href = item.path;
    a.dataset.link = '';
    const label = document.createElement('span');
    label.textContent = item.label;
    a.append(icon(item.icon), label);
    nav.append(a);
  }

  const sync = document.createElement('div');
  sync.className = 'sync-indicator';
  sync.setAttribute('role', 'status');
  sync.setAttribute('aria-live', 'polite');

  // which build this is (environment, version; data version in the tooltip)
  const version = document.createElement('div');
  version.className = 'app-version';
  // the study streak, on every screen (services/streak.js); Stats has the details
  const streak = document.createElement('a');
  streak.className = 'streak-pill';
  streak.href = '/stats';
  streak.dataset.link = '';
  streak.hidden = true;
  const top = document.createElement('div');
  top.className = 'top-bar';
  top.append(version, streak, sync);

  root.replaceChildren(nav, top, main);

  /** @param {string} pathname */
  function setActive(pathname) {
    for (const a of nav.querySelectorAll('a')) {
      const href = a.getAttribute('href') ?? '';
      // deck options and presets belong to the Decks tab
      const active =
        href === '/'
          ? pathname === '/' || pathname.startsWith('/options/') || pathname.startsWith('/presets')
          : pathname.startsWith(href);
      a.toggleAttribute('aria-current', active);
    }
  }

  /** @param {SyncIndicator} s */
  function setSync(s) {
    const t = strings.sync;
    let state = 'ok';
    let text = t.synced;
    if (s.mode === 'local') {
      state = 'local';
      text = t.local;
    } else if (s.outdated) {
      // a newer build wrote the data: this one only reads until reloaded
      state = 'outdated';
      text = t.outdated;
    } else if (!s.online) {
      state = 'offline';
      text = s.pending ? t.offlinePending(s.pending) : t.offline;
    } else if (s.connecting) {
      state = 'pending';
      text = s.pending ? t.syncing(s.pending) : t.connecting;
    } else if (s.pending) {
      state = 'pending';
      text = t.syncing(s.pending);
    } else if (s.update) {
      // a newer build is deployed; offered once nothing waits to be saved
      state = 'update';
      text = t.outdated;
    }
    sync.dataset.state = state;
    sync.textContent = text;
    sync.title = s.mode === 'local' ? strings.auth.localOnly : text;
    sync.onclick = state === 'outdated' || state === 'update' ? reloadApp : null;
  }

  /** @param {{env: string, label: string, title: string}} v */
  function setVersion(v) {
    version.dataset.env = v.env;
    version.textContent = v.label;
    version.title = v.title;
  }

  /** @param {import('../core/stats/streak.js').StreakInfo | null} s  null or 0: hidden */
  function setStreak(s) {
    streak.hidden = !s || s.current <= 0;
    if (!s || streak.hidden) return;
    const label = (s.frozen ? strings.streak.frozenTitle : strings.streak.chipTitle)(s.current);
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = s.frozen ? '❄️' : '🔥';
    const num = document.createElement('span');
    num.className = 'streak-num';
    num.textContent = s.current.toLocaleString(locale);
    streak.replaceChildren(mark, num);
    streak.title = label;
    streak.setAttribute('aria-label', label);
  }

  return { outlet: main, setActive, setSync, setVersion, setStreak };
}
