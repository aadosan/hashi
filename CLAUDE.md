# CLAUDE.md

Hashi (橋): a self-hosted, Anki-compatible spaced-repetition PWA for Japanese, Polish and English.
Behaviour: [SPEC.md](SPEC.md). Setup of an instance: [docs/SETUP.md](docs/SETUP.md).

## Commands

```bash
npm run dev            # Vite dev server (serves /api/ai and /api/tts from the Netlify functions with .env)
npm test               # Vitest (tests/**/*.test.js)
npm run lint           # ESLint flat config
npm run format         # Prettier
npm run build          # dist/
npm run test:emulator  # Firestore emulator tests (Java 21+), scripts/test-emulator.mjs
npm run deploy:rules   # build/firestore.rules from ALLOWED_UIDS, deploy rules + indexes
node scripts/make-icons.mjs   # public/icons from icon-source.png
```

Behind TLS inspection npm and node need `NODE_OPTIONS=--use-system-ca`.

## Architecture

```
src/
  main.js        bootstrap: storage -> collection service -> router
  strings/       all UI text: en.js, pl.js, ja.js (same keys, tested); index.js picks one per device
  app/           router (History API, "screen:leave" event), shell (nav, top bar: build, streak, sync),
                 theme, glass, context, build label + update check, data version
  core/          PURE functions: no DOM, no storage, no Date.now()
    ai/          assistant prompts and context, Add with AI (card types, prompt, placement), models, TTS text
    apkg/        .apkg read / export, protobuf, card conversion, import plan, custom data
    lang/        study-language profiles (ja, pl, en)
    pron/        pronunciation check (pl, ja, pitch, accent dictionary)
    reminders/   reminder rule (shared with the server) and forecast
    stats/       statistics, streak
    model/       types (JSDoc), ids/guids, decks tree, stock note types, defaults
    template/    parse, render, filters, cloze, type-answer (+ difflib diff), av tags
    cardgen/     which cards a note produces (cardgen.rs rules)
    sched/       clock (freeze), day cutoff, fsrs wrapper, queue/counts, answer, replay, freeze ops,
                 load balancer, optimizer data, recovery
    search/      Anki-syntax subset parser + matcher
    text/        strip_html & friends
  services/      collection (all mutations, undo), study session, card content, settings, AI, Add with AI,
                 TTS, pronunciation, reminders, streak, sync, import / export, language setup
  storage/       Storage interface + idb/ (local-only mode, contract tests), firestore/ (+ meta docs)
  ui/            dom helpers, format, components/ (card-view shadow DOM, field editor, toast, dialogs,
                 freeze banner, AI panel, speak / pron buttons, guides) and screens/
  styles/        tokens.css (light/dark), base.css, screens.css, glass.css (loaded last)
  workers/       .apkg import, pronunciation model (ONNX)
netlify/functions/   ai.mjs (Gemini), tts.mjs (Azure), optimize.mjs (fsrs-rs), reminders.mjs (hourly),
                     push-test.mjs; shared code in netlify/lib/
tests/               mirrors src/ (core, services, storage contract, functions, ui)
```

Dependency direction: `ui → services → storage/interface → idb | firestore`, `services → core`, `ui → core`
(pure helpers only). `core` never imports ui, services or storage. UI never touches storage directly.
`core/reminders/reminders.js` imports nothing from `core/sched` (it is bundled into the server function).

## Time

Services read `Date.now()` (injectable `now`) and convert with `studyTime(real, freezePeriods)`; everything
in `core/sched` takes the time as a parameter. Study days start at 04:00 in the collection time zone
(`settings.timeZone`, set by the first device with complete data, changeable in Settings > Scheduling;
`core/sched/day.js setTimeZone` holds it as module state). A freeze lasts whole days (`wholeDaysEnd`), so the
cutoff stays at 04:00 real time. Card `due` / `lastReview` are on the study clock, revlog `t` is real time.
ts-fsrs counts UTC dates, so every call gets `engineCard` (core/sched/fsrs.js).

## Key mechanisms

- **Scheduler**: ts-fsrs 5.x (FSRS-6, 21 weights). Short-term steps on; new presets 1m 10m 1d, relearning
  10m 1d. Review intervals are picked when answering (load balancer + Easy Days, `core/sched/load-balancer.js`,
  port of rslib load_balancer.rs / fuzz.rs; else fuzz seeded with `${card.id}_${reps}_${rating}`) and stored
  as `fixedIvl`, so the button's interval is the one the answer gets and replay keeps it.
- **Revlog is the source of truth**: entries live in the card document
  `{t, rating, state, elapsed, duration, ivl, lastIvl, difficulty, stability, type, fixedIvl?, keepCounts?}`;
  card state is reproducible by replay (`core/sched/replay.js`). Resets append a manual entry (rating 0, type 4).
- **Queue** (Anki v3 order): intraday learning due now; reviews mixed with interday learning, new cards
  interspersed (port of Anki's Intersperser); learn-ahead (20 min) only when nothing else is left. Reviews by
  due day, then a stable pseudo-random key; during catch-up by lowest retrievability. Parent limits cap children.
- **FSRS optimizer**: `core/sched/optimize.js` builds training data, `netlify/lib/optimize.mjs` runs fsrs-rs
  (`@open-spaced-repetition/binding`); `services/optimize.js` applies parameters only when RMSE is at least 5%
  lower (`MIN_IMPROVEMENT`), w0-w3 capped (`core/sched/params.js`), and replays the preset's cards (undoable).
  Automatic monthly after enough answers, in production deploys only (`__DEPLOY_CONTEXT__`).
- **Freeze time** (SPEC §3.1): study clock = real time minus freeze durations (`core/sched/clock.js`);
  catch-up window after unfreezing; retroactive "I was away since".
- **Backlog recovery** (`core/sched/recovery.js`): offered when overdue reviews pile up; caps the day's
  reviews, lowest retrievability first, no new cards; the reminder forecast applies the same cap.
- **Streak** (`core/stats/streak.js`, `services/streak.js`): a day counts when it has an answer and
  `col.totalCounts().review === 0`; frozen days (>= half covered, `isFrozenDay`, shared with stats) are
  skipped. Days in `users/{uid}/meta/streak` (`arrayUnion`, no `updatedAt`). Shown in the top bar
  (`shell.setStreak`) and in Stats.
- **Reminders** (SPEC §12.1): `users/{uid}/meta/push` holds settings, subscriptions, the forecast (with a
  streak snapshot) and `lastSent`; the hourly function applies `core/reminders/reminders.js` `decide`
  (regular / rescue, calm / ambitious tone) and also reads `meta/streak`. Texts in `strings.reminders`.
- **Sync** (Firestore): local cache, deltas by server `syncedAt`, soft deletes (`_deleted`), revlog merges with
  `arrayUnion`, undo uses `arrayRemove`. Every write carries `_by` (device), `_v` = `DATA_VERSION`
  (`src/app/version.js`, bump it when the same data would be written differently) and `_at` (server time).
  Rules (`firestore.rules.template` → `scripts/build-rules.mjs`): owner + `ALLOWED_UIDS`, last write wins by
  `updatedAt` except cards / aiCache, and `sameOrNewerBuild`. Cards carry `_rl`; `reconcileCards` replays
  only cards whose revlog grew. A newer `_v` makes this build read-only until reloaded.
- **Undo**: every mutation goes through `undo.write`, which stores the previous docs.
- **.apkg** (`core/apkg/`): own code (JSZip + fzstd + sql.js, hand-written protobuf); import replays revlog,
  else uses cards.data FSRS state, else bridges from SM-2. Export writes Legacy 2 with Anki's cards.data keys.
  Hashi-only data travels in Anki custom data / extra deck JSON keys (`pwaLanguage`, `pwaAiRole`, `wfc`, `wfd`).
  Cite Anki source files in comments.
- **Study languages** (`core/lang/languages.js`): `Deck.language` (inherited by subdecks) else
  `Settings.studyLanguage`; decides pronunciation, assistant presets and "Add with AI" card types.
- **AI assistant** (`netlify/functions/ai.mjs`): verifies the Firebase ID token (jose), `ALLOWED_UIDS`, calls
  Gemini with a model chain (`core/ai/models.js`: next model on 429 / 503 / no start in time). Key per account
  from `GEMINI_KEYS`, else `GEMINI_TEXT_API_KEY`. Preset answers cached in `aiCache` by
  sha-256(noteId + action + language + fields + `PROMPT_VERSIONS`).
- **Add with AI** (`core/ai/add-card.js`, `card-types.js`, `placement.js`, `services/ai-add.js`): only decks
  with `Deck.aiRole`; general card types per language (ja: Japanese / Reading / Romaji / English; pl, en:
  Word / Meaning / …), created on first save; a word is Recognition + Production, Production waits
  `PRODUCTION_DELAY_DAYS` (Card.waitFor). The user reviews and saves.
- **Pronunciation** (`netlify/functions/tts.mjs`, `services/tts.js`): Azure AI Speech, one recording per
  button stored locally and in `users/{uid}/audio/{id}`; device voices only offline or when Azure fails;
  a refused key is `key_refused`.
- **Pronunciation check** (`core/pron/`, `workers/pron.worker.js`): wav2vec2 models via ONNX Runtime Web in a
  worker, cached in Cache Storage; Polish by variants of a Japanese speaker's typical mistakes, Japanese by
  mora length and pitch against the Kanjium accent dictionary (`public/data/accents-v1.tsv`, CC BY-SA 4.0).
- **UI**: settings-style screens use `ui/components/form-rows.js`; first-run guides (`ui/guides.js`), practice
  deck for a new user (`ui/tutorial.js`); keyboard shortcuts per device (`ui/shortcuts.js`); Liquid Glass look
  (`styles/glass.css`, refraction in Chromium only, `app/glass-refract.js`).
- **Browser automation**: when the window is hidden, screenshots time out and `<dialog>` close events / rAF
  do not fire; dialogs settle from button handlers for this reason.

## Conventions

- Vanilla JS ES modules with JSDoc types (`jsconfig.json` checkJs). No UI framework. Small modules.
- Ask before adding dependencies.
- Code, comments and commits in English (Conventional Commits). UI text only in `src/strings/`; a new key
  goes into en.js, pl.js and ja.js.
- Semantic Versioning in package.json (shown in the top bar) + CHANGELOG.md (Keep a Changelog); tag releases
  `vX.Y.Z`. `DATA_VERSION` is separate (the shape of written data).
- Every UI decision: one level of dialogs at most; destructive actions get undo or a confirmation.
- Tests first for behaviour changes; `npm test`, `npm run lint`, `npm run build` green before a merge.
