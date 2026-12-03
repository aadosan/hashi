import './styles/tokens.css';
import './styles/base.css';
import './styles/screens.css';
import './styles/glass.css';
import { createShell } from './app/shell.js';
import { DATA_VERSION } from './app/version.js';
import { buildEnv, fullVersion } from './app/build-label.js';
import { watchForUpdates } from './app/update-check.js';
import { createRouter } from './app/router.js';
import { applyTheme } from './app/theme.js';
import { initGlass } from './app/glass.js';
import { strings, uiLanguage } from './strings/index.js';
import { createIdbStorage } from './storage/idb/idb-storage.js';
import { createCollection } from './services/collection.js';
import { createOptimizer } from './services/optimize.js';
import { createAiAdd } from './services/ai-add.js';
import { createMediaStore } from './storage/media-store.js';
import { createCheckpointStore } from './storage/checkpoint-store.js';
import { createAiService } from './services/ai.js';
import { createTtsService } from './services/tts.js';
import { createPronService } from './services/pron.js';
import { createReminderService } from './services/reminders.js';
import { createStreakService } from './services/streak.js';
import { createLocalStreakStore } from './storage/streak-local.js';
import { decksScreen } from './ui/screens/decks.js';
import { studyScreen } from './ui/screens/study.js';
import { libraryScreen } from './ui/screens/library.js';
import { editorScreen } from './ui/screens/editor.js';
import { settingsScreen } from './ui/screens/settings.js';
import { deckOptionsScreen, presetScreen } from './ui/screens/deck-options.js';
import { presetsScreen } from './ui/screens/presets.js';
import { noteTypesScreen } from './ui/screens/note-types.js';
import { importScreen } from './ui/screens/import.js';
import { exportScreen } from './ui/screens/export.js';
import { statsScreen } from './ui/screens/stats.js';
import { placeholderScreen } from './ui/screens/placeholder.js';
import { toast } from './ui/components/toast.js';
import { readPref, writePref } from './ui/dom.js';
import { leaveGuides, watchGuides } from './ui/guides.js';

/** First pull before the collection is created, so a new device does not create defaults twice. */
const INITIAL_PULL_TIMEOUT_MS = 15_000;

/** Auth network calls during startup give up after this (see failFastAuthRequests). */
const AUTH_STARTUP_TIMEOUT_MS = 4_000;

/** Startup shows the step it waits for when slow (diagnoses offline starts on the phone). */
const SLOW_BOOT_MS = 3_000;
let bootStep = 'start';
let bootStarted = Date.now();
/** @param {string} name */
const step = (name) => {
  bootStep = name;
};

/**
 * Connect to Firebase when configured: sign in, then a Firestore-backed storage
 * with sync. Without configuration the app runs on IndexedDB only (dev / offline).
 * @param {HTMLElement} root
 * @param {ReturnType<typeof createShell>} shell
 */
async function connect(root, shell) {
  step('modules');
  const { configFromEnv, initFirebase, failFastAuthRequests } =
    await import('./storage/firestore/firebase.js');
  const config = configFromEnv();
  if (!config) {
    shell.setSync({ mode: 'local' });
    return {
      storage: await createIdbStorage(),
      account: null,
      sync: null,
      pushDoc: null,
      audioDoc: null,
      streakStore: createLocalStreakStore(),
    };
  }
  const { onAuthStateChanged, signOut } = await import('firebase/auth');
  const { createFirestoreStorage, localKeyValue } =
    await import('./storage/firestore/firestore-storage.js');
  const { createSync } = await import('./services/sync.js');
  const { createPushDoc } = await import('./storage/firestore/push-doc.js');
  const { createAudioDoc } = await import('./storage/firestore/audio-doc.js');
  const { createStreakDoc } = await import('./storage/firestore/streak-doc.js');
  const restoreAuthFetch = failFastAuthRequests(AUTH_STARTUP_TIMEOUT_MS);
  const fb = initFirebase(config);
  step('auth');
  // dev-only handle for debugging sync from the browser console
  if (import.meta.env.DEV) /** @type {any} */ (window).__hashi = { fb };

  /** @type {import('firebase/auth').User | null} */
  let user = await new Promise((resolve) => {
    const off = onAuthStateChanged(fb.auth, (u) => {
      off();
      resolve(u);
    });
  });
  restoreAuthFetch();
  if (!user) {
    const { showLogin } = await import('./ui/screens/login.js');
    user = await showLogin(root, fb.auth);
    root.replaceChildren(...shellNodes);
    bootStarted = Date.now(); // time on the sign-in screen is not startup time
  }

  step('storage');
  const storage = createFirestoreStorage(fb.db, user.uid, {
    keyValue: localKeyValue(),
    version: DATA_VERSION,
    outdatedMessage: strings.sync.outdatedError,
    onWriteError: (e) => {
      console.error(e);
      const code = /** @type {any} */ (e)?.code;
      toast(
        code === 'permission-denied'
          ? strings.sync.rejected
          : strings.sync.failed(String(code ?? e)),
        { kind: 'error' },
      );
    },
  });
  let update = false;
  const show = () => shell.setSync({ mode: 'cloud', ...storage.status(), update });
  storage.subscribe(show);
  show();
  watchForUpdates({ commit: __APP_COMMIT__, dataVersion: DATA_VERSION }, (deployed) => {
    update = true;
    storage.noteDataVersion(deployed.dataVersion);
    show();
  });

  const sync = createSync(storage, {
    onChanges: (n) => onSyncChanges(n),
    onPulled: () => onPulled(),
    onError: (e) => console.warn('[sync]', e),
  });
  const signedInUser = user;
  const notAllowed = async () => {
    // signed in, but not in ALLOWED_UIDS (or rules not deployed yet)
    const { showNotAllowed } = await import('./ui/screens/login.js');
    showNotAllowed(root, signedInUser, async () => {
      await signOut(fb.auth);
      location.assign('/');
    });
  };
  /** @param {unknown} e */
  const isDenied = (e) => /** @type {any} */ (e)?.code === 'permission-denied';

  if (!storage.hasSynced() && navigator.onLine) {
    step('first sync');
    // First run on this device: wait for the pull, so the collection is not
    // created empty (duplicate default decks / note types) before data arrives.
    try {
      await Promise.race([
        sync.run({ rethrow: true }),
        new Promise((r) => setTimeout(r, INITIAL_PULL_TIMEOUT_MS)),
      ]);
    } catch (e) {
      if (isDenied(e)) {
        await notAllowed();
        return new Promise(() => {}); // stop booting
      }
      console.warn('[sync] initial pull failed', e);
    }
  } else {
    // Known device: start from the local cache at once and sync in the background.
    setTimeout(() =>
      sync.run({ rethrow: true }).catch((e) => {
        if (isDenied(e)) notAllowed();
      }),
    );
  }
  return {
    storage,
    sync,
    pushDoc: createPushDoc(fb.db, user.uid),
    audioDoc: createAudioDoc(fb.db, user.uid),
    streakStore: createStreakDoc(fb.db, user.uid),
    account: {
      email: user.email ?? '',
      getIdToken: () => {
        const current = fb.auth.currentUser;
        return current ? current.getIdToken() : Promise.reject(new Error('signed out'));
      },
      signOut: async () => {
        await signOut(fb.auth);
        location.assign('/');
      },
    },
  };
}

/** @type {Node[]} */
let shellNodes = [];

/** Build label in the top bar: environment and SemVer version (src/app/build-label.js). */
function buildLabel() {
  const env = buildEnv(/** @type {string} */ (__DEPLOY_CONTEXT__));
  const version = fullVersion(__APP_VERSION__, __APP_COMMIT__);
  return {
    env,
    label: `${strings.build[env]} · ${version}`,
    title: strings.build.dataVersion(DATA_VERSION),
  };
}

async function boot() {
  const root = /** @type {HTMLElement} */ (document.getElementById('app'));
  initGlass();
  const shell = createShell(root);
  shell.setVersion(buildLabel());
  shellNodes = [...root.childNodes];

  // Ask the browser not to evict offline data (SPEC §10). Granted silently for
  // installed PWAs in most browsers; a refusal only means best-effort storage.
  navigator.storage?.persist?.().catch(() => {});

  const slow = setInterval(() => {
    const ms = Date.now() - bootStarted;
    if (bootStep === 'failed') clearInterval(slow);
    else if (ms >= SLOW_BOOT_MS)
      shell.outlet.textContent = strings.boot.slow(
        bootStep,
        Math.round(ms / 1000),
        navigator.onLine,
      );
  }, 1000);

  const { storage, account, sync, pushDoc, audioDoc, streakStore } = await connect(root, shell);
  step('collection');
  // The first pull may still be running (startup does not wait for it forever):
  // defaults are then created after it, from complete data.
  const synced = !sync || /** @type {any} */ (storage).hasSynced() || !navigator.onLine;
  const col = await createCollection(storage, { seedDefaults: synced });
  await col.ensureTimeZone(synced);
  const optimizer = createOptimizer({ col, getIdToken: account?.getIdToken ?? null });
  let housekeeping = false;
  onPulled = async () => {
    if (housekeeping) return;
    housekeeping = true;
    try {
      if (!synced) {
        await col.afterFirstSync();
        await col.ensureTimeZone(true);
      }
      await col.removeDuplicateNoteTypes();
    } catch (e) {
      housekeeping = false;
      console.warn('[sync] housekeeping failed', e);
      return;
    }
    // With complete data: optimize FSRS parameters of presets that are due (monthly).
    // Production deploys only: staging, previews and local builds share the data, and
    // a version without the new parameters would replay the rescheduled cards back.
    // (Not the hostname: staging has its own auth domain.)
    if (__DEPLOY_CONTEXT__ !== 'production') return;
    optimizer
      .autoOptimize()
      .then((done) => {
        for (const { name, result } of done)
          if (result.status === 'updated')
            toast(strings.optimize.autoUpdated(name), {
              actionLabel: strings.common.undo,
              onAction: () => col.undo.undo(),
              timeout: 6000,
            });
      })
      .catch((e) => console.warn('[optimize]', e));
  };
  // a pull that finished before the collection existed
  if (pulledEarly) onPulled();
  step('local stores');
  const media = await createMediaStore();
  const checkpoints = await createCheckpointStore();
  step('settings');

  const refreshTheme = async () => applyTheme((await col.getSettings()).theme);
  await refreshTheme();

  const ai = createAiService({
    storage,
    getIdToken: account?.getIdToken ?? null,
    getModelChoice: async () => (await col.getSettings()).aiModel,
  });
  // dev-only handle for the console
  if (import.meta.env.DEV)
    /** @type {any} */ (window).__hashi = { .../** @type {any} */ (window).__hashi, col };
  const streak = createStreakService({ col, store: streakStore });
  /** @type {import('./app/context.js').AppContext} */
  const app = {
    col,
    media,
    checkpoints,
    account,
    ai,
    aiAdd: createAiAdd(col, ai),
    tts: createTtsService({
      media,
      audioDoc,
      getIdToken: account?.getIdToken ?? null,
      getVoices: async () => (await col.getSettings()).ttsVoices,
    }),
    pron: createPronService(),
    streak,
    reminders: createReminderService({
      pushDoc,
      col,
      streak,
      getIdToken: account?.getIdToken ?? null,
      vapidPublicKey: import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '',
      language: uiLanguage,
      deviceLabel: (kind) => (kind === 'android' ? 'Android' : strings.reminders.devices[kind]),
    }),
    optimizer,
    navigate: (path) => router.navigate(path),
    refreshTheme,
  };

  // the streak in the top bar: at start, when a day is marked, when the app comes back
  const showStreak = () =>
    streak
      .info()
      .then(shell.setStreak)
      .catch((e) => console.warn('[streak]', e));
  streak.onChange(showStreak);
  showStreak();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') showStreak();
  });
  // the forecast carries the streak: mark today first
  const checkThenForecast = () =>
    streak
      .check()
      .catch((e) => console.warn('[streak]', e))
      .finally(() => app.reminders.refreshForecast());
  if (import.meta.env.DEV)
    /** @type {any} */ (window).__hashi.seedStreak = (/** @type {string} */ fromIso) =>
      streak.seed(fromIso);

  let lastPath = location.pathname;
  const router = createRouter(
    shell.outlet,
    [
      { path: '/', render: () => decksScreen(app) },
      { path: '/study', render: () => studyScreen(app, {}) },
      { path: '/study/:deckId', render: ({ params }) => studyScreen(app, params) },
      { path: '/library', render: () => libraryScreen(app) },
      { path: '/add', render: () => editorScreen(app, {}) },
      { path: '/edit/:noteId', render: ({ params }) => editorScreen(app, params) },
      { path: '/settings', render: () => settingsScreen(app) },
      { path: '/presets', render: () => presetsScreen(app) },
      { path: '/presets/:id', render: ({ params }) => presetScreen(app, params) },
      { path: '/options/:deckId', render: ({ params }) => deckOptionsScreen(app, params) },
      { path: '/note-types', render: () => noteTypesScreen(app, {}) },
      { path: '/import', render: () => importScreen(app) },
      { path: '/stats', render: () => statsScreen(app) },
      { path: '/export', render: () => exportScreen(app, {}) },
      { path: '/export/:deckId', render: ({ params }) => exportScreen(app, params) },
      { path: '/note-types/:id', render: ({ params }) => noteTypesScreen(app, params) },
    ],
    () => placeholderScreen(strings.notFound),
    (pathname) => {
      shell.setActive(pathname);
      leaveGuides();
      // after studying, the streak and the reminder forecast change
      if (lastPath.startsWith('/study')) checkThenForecast();
      lastPath = pathname;
    },
  );
  app.reminders.start();
  // pronunciation moved from Gemini TTS to Azure: its recordings go, once per device
  if (app.tts.available && !readPref('tts.geminiRemoved', false))
    setTimeout(() => {
      app.tts
        .removeGeminiRecordings()
        .then(() => {
          if (navigator.onLine) writePref('tts.geminiRemoved', true);
        })
        .catch((e) => console.warn('[tts] removing Gemini recordings', e));
    }, 10_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') checkThenForecast();
  });

  if (sync) {
    // Changes from other devices: refresh the deck list directly; elsewhere
    // (e.g. mid-review) offer a refresh instead of interrupting.
    onSyncChanges = (n) => {
      refreshTheme();
      if (location.pathname === '/') router.render();
      else
        toast(strings.sync.changes(n), {
          actionLabel: strings.sync.refresh,
          onAction: () => router.render(),
          timeout: 2000,
        });
    };
    sync.attach();
  }

  // Close open "⋯" menus on outside click or after choosing an item.
  document.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    for (const d of document.querySelectorAll('details.row-menu[open]')) {
      if (!d.contains(target) || target.closest('.menu button')) d.removeAttribute('open');
    }
  });

  clearInterval(slow);
  router.render();
  // first-run guides, one per screen (Settings > Guide shows them again)
  watchGuides(shell.outlet, {
    col,
    refresh: () => router.render(),
    // before the first pull of a device its deck list says nothing about the account
    ready: () => !sync || /** @type {any} */ (storage).hasSynced(),
  });
}

/** Set once the router exists; changes pulled before that need no refresh. */
/** @type {(n: number) => void} */
let onSyncChanges = () => {};
/** Housekeeping after a pull; set once the collection exists. @type {() => Promise<void>} */
let onPulled = async () => {
  pulledEarly = true;
};
let pulledEarly = false;

boot().catch((e) => {
  step('failed');
  console.error(e);
  const app = document.getElementById('app');
  if (app) app.textContent = strings.errors.generic(e instanceof Error ? e.message : String(e));
});
