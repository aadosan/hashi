# Hashi: specification

Self-hosted spaced repetition app for learning Japanese, Polish and English, for one person or a few allow-listed accounts per instance. Compatible with Anki .apkg files, offline-first PWA, cloud sync of card content and progress between devices (computer, phone), AI assistant and pronunciation on cards. Same core capabilities as Anki, much simpler interface.

How it is built: CLAUDE.md. Changes: CHANGELOG.md. This spec describes the current behaviour and is updated with every change of behaviour.

## 1. Product principles (simpler than Anki)
- Anki's data model (note types, notes, cards) is kept internally for compatibility, but the UI hides it by default. The user picks a "card kind" (Basic, Basic + reversed, Cloze, Typing); custom note types and template editing live in an "Advanced" section.
- One screen per task: Decks, Study, Library, Add/Edit, Settings. No nested dialogs deeper than one level.
- No query language required. Filters are visible chips; Anki search syntax is an optional power feature.
- Deck options show three controls (desired retention, new/day, reviews/day). Everything else is collapsed under "Advanced".
- Empty states always show the next action (e.g. empty deck list: "Import .apkg" and "Create deck").
- Every destructive action has undo or a confirmation.

## 2. Fixed stack
- Vanilla JavaScript (ES modules), HTML, CSS. No UI framework. JSDoc types. Vite as dev server and bundler.
- vite-plugin-pwa (Workbox) for service worker and manifest.
- Scheduler: ts-fsrs, short-term learning steps enabled. Use the FSRS version that matches current Anki (FSRS-6 if ts-fsrs supports it; check).
- .apkg: JSZip, sql.js (WASM served locally and precached), fzstd, protobufjs or a minimal hand-written protobuf decoder. The .apkg code is Hashi's own (github.com/eikowagenknecht/srs-converter served as a reference).
- Backend: Firebase Auth (Google sign-in; popup on desktop, redirect in the installed iOS PWA), Cloud Firestore with persistentLocalCache + persistentMultipleTabManager. No Cloud Storage in v1.
- Access is limited to the uids in ALLOWED_UIDS: the deployed firestore.rules are generated from a template with that list, so the uid is not committed.
- Hosting: Netlify. Netlify Functions: /api/ai proxies Gemini; /api/tts proxies Azure AI Speech (pronunciation, §11.1); reminders (scheduled) and /api/push-test send study reminders (web-push); /api/optimize runs the FSRS optimizer (fsrs-rs via @open-spaced-repetition/binding). Functions verify the Firebase ID token with jose.
- Pronunciation check: ONNX Runtime Web loaded from jsDelivr in a worker, speech models from Hugging Face (CLAUDE.md, Pronunciation check).
- Markdown rendering: marked + DOMPurify. Card HTML sanitized with DOMPurify before rendering.
- Tests: Vitest. Lint/format: ESLint + Prettier.

## 3. Scheduling
- FSRS via ts-fsrs. request_retention default 0.9, configurable per deck preset. Default parameters until the preset has enough history; then the optimizer (fsrs-rs on the server) replaces them when they are clearly better (CLAUDE.md, FSRS optimization).
- Ratings Again / Hard / Good / Easy; each button shows the next interval.
- Day boundary 04:00 local time. Per-deck limits: new/day (default 20), reviews/day (default 200). Deck list shows new / learning / due counts. Subdecks via "Parent::Child"; parent counts include children.
- Queue order (Anki v3): due learning cards first, then reviews by due day (within a day in a stable pseudo-random order; during catch-up by lowest retrievability) mixed with interday learning, new cards interleaved (CLAUDE.md, Queue).
- Bury siblings (cards of the same note) until the next day: on by default for new and review cards.
- Undo last answer. Suspend, bury (buried cards return next day). Flag (red, orange, green, blue) kept for Anki compatibility.
- Leech detection: after the preset's leech threshold (default 4; Anki uses 8) tag the note "leech" and show a notice.
- Every answer appends a revlog entry to the card's own revlog array (one Firestore write per review).
- Revlog is the source of truth: card state must be reproducible by replaying it with ts-fsrs. Use arrayUnion so entries from two offline devices merge. Each card stores `_rl`, the revlog length its state was computed from; after sync, a card whose revlog length differs is replayed and its state rewritten.

### 3.1 Freeze time
- Global setting. Freeze periods are stored in settings as a list of {start, end} (end null while a freeze is active) and sync like any other setting.
- Study clock: scheduling uses effective time = real time minus the total duration of all freeze periods before that moment (including the elapsed part of an active one). Due dates, intervals, queue building, counts, the day cutoff and FSRS elapsed days all use the study clock. Card due / lastReview are stored on the study clock. Freezing and unfreezing write no card records.
- The study clock is a pure function in core/sched (clock.js) taking real time and freeze periods. Nothing in core calls Date.now(); the current time is injected.
- A freeze lasts whole days: unfreezing (and "I was away since") rounds the end down to the last full day after the start, so the day cutoff stays at 04:00 real time. A freeze shorter than a day skips nothing.
- While frozen: nothing is due and no new cards are shown. The deck list shows a frozen state with an "Unfreeze" button.
- Retroactive freeze: "I was away since <date>", default = the day after the last review. It creates a period from that date until now. It is allowed only if no reviews exist in that period.
- After unfreeze: during a catch-up window (default 7 days, configurable) the review queue is ordered by lowest FSRS retrievability first instead of due date. Daily limits are unchanged.
- A warning is shown when a freeze exceeds 14 days: memory still decays during a freeze and young cards will be affected. There is no hard limit.
- Revlog entries keep real timestamps. Replay converts them to the study clock with the same freeze periods.

## 4. Card model (Anki-compatible)
- Note types with fields, card templates (qfmt / afmt) and CSS. Built-in: Basic, Basic (and reversed card), Cloze, Basic (type in the answer).
- Card generation follows Anki: a template produces a card only if its front side renders non-empty; cloze produces one card per cN number. Re-evaluate on note edit (add new cards, report cards that became empty).
- Template renderer supports: {{Field}}, {{FrontSide}}, {{#Field}}..{{/Field}}, {{^Field}}..{{/Field}}, {{cloze:Field}} (c1..cN, hints, nested clozes), {{type:Field}} and {{type:cloze:Field}} (input on front, diff on back with classes typeGood / typeBad / typeMissed), {{text:}}, {{hint:}}, {{furigana:}}, {{kana:}}, {{kanji:}} (ruby syntax "Kanji[reading]"), {{tts lang:Field}} (options voices=, speed=, and the cloze-only variant {{tts lang:cloze-only:Field}}) and [anki:tts] tags via the Web Speech API; unavailable voices fall back to the default voice for the language. [sound:file] renders an audio player, autoplay configurable. Unknown filters: render the raw field and log a console warning.
- Each card renders in a shadow DOM with the note type CSS scoped to it.

## 5. Add / Edit
- Default view: pick deck and card kind, fill fields, tags, save. Ctrl+Enter saves.
- Formatting: bold, italic, underline, ruby (furigana), clear formatting, HTML source toggle per field.
- Cloze shortcut Ctrl+Shift+C (next number), Ctrl+Alt+Shift+C (same number).
- Sticky fields (pin icon per field; content kept after save).
- Duplicate check on the first field within the same note type; warn, do not block.
- Live preview of front and back.
- Advanced section: create/rename note types, add/rename/reorder/delete fields, edit templates and CSS with live preview.
- Edits sync to all devices. No media attach in v1.
- Out of scope v1: change note type, MathJax, audio recording, image occlusion.

## 6. Library (card browser)
- One list of notes; each row expands to show its cards (deck, state, due, interval, flag). No separate cards/notes mode.
- Columns: sort field, deck, card kind, tags, due, created, modified. Sortable.
- Search box: plain text over all fields. Filter chips: deck, tag, state (new / learning / review / suspended / buried), due today, flag, added in last N days.
- Optional Anki syntax subset in the same box: deck:, tag:, note:, is:new|learn|review|suspended|buried|due, flag:N, added:N, "exact phrase", -negation.
- Bulk actions on selection: move deck, add/remove tags, suspend/unsuspend, flag, reset progress (to new), delete.
- Card info panel: created date, review history from revlog, current stability / difficulty / retrievability.
- Reposition new cards: the Due column shows a new card's place in its deck's new-card queue; it can be moved there (undoable).
- Out of scope: find and replace, saved searches. No "set due date" for studied cards (decision: due dates come only from FSRS answers).

## 7. .apkg import
### 7.1 Formats (detect by files present in the ZIP; use the meta file when present)
- collection.anki2 only: Legacy 1, schema v11, JSON config in TEXT columns, JSON media map, no meta.
- collection.anki2 + collection.anki21: Legacy 2, schema v11 in collection.anki21, collection.anki2 is a dummy, JSON media map, meta file.
- collection.anki2 + collection.anki21b: Latest, schema v18, database zstd-compressed inside the ZIP, config as protobuf in BLOB columns (notetypes, fields, templates, decks, deck_config tables), media map as protobuf MediaEntries, meta file (protobuf PackageMetadata, version 3).
- Media files are numbered entries (0, 1, 2...) in the ZIP root; in Latest they may be zstd-compressed.
- References: eikowagenknecht.com/posts/understanding-the-anki-apkg-format (series), github.com/ankitects/anki (proto/anki/import_export.proto, proto/anki/notetypes.proto, rslib/src/import_export, rslib/src/storage/schema11.sql, rslib/src/storage/upgrades). Do not guess; cite the source in code comments.
### 7.2 Behavior
- Import note types, decks, notes, cards, tags, revlog, media (media to local storage, see 9.2).
- Notes matched by guid. Update policy option: "if newer" (default, compare note mod time), "always", "never". Missing notes are always added.
- Note types matched by id. If fields and templates are structurally identical, update templates and CSS per the same policy. If the structure differs, import into a copy of the note type and list it in the summary. Merging note types is out of scope v1.
- Cards matched by id; scheduling of existing cards is kept unless the user chose "always".
- Option "Import scheduling" (default on). Off: cards become new, revlog skipped, tags "leech" and "marked" removed.
- Scheduling on import: if revlog exists, replay with ts-fsrs. Else if cards.data holds FSRS memory state, use it. Else approximate FSRS state from SM-2 interval and due.
- Parsing runs in a Web Worker with a progress UI.
- Import summary: counts added / updated / skipped per object type, note types imported as copies, unsupported features, notice when media was stored locally only.

## 8. .apkg export
- Format: Legacy 2 (collection.anki21 schema v11 + dummy collection.anki2 + meta with version 2 + JSON media map). Current Anki and most third-party tools import it.
- Scope: one deck with subdecks, or the whole collection.
- Options: "Include scheduling" (default on; off resets cards to new, drops revlog, removes "leech" and "marked" tags), "Include media".
- Due dates are stored on the study clock (section 3.1); export converts them to real dates. Revlog timestamps are already real.
- Write FSRS memory state into cards.data using the exact keys Anki uses (read rslib card data struct; FSRS-6 stores stability, difficulty and decay). Preserve unknown keys in cards.data from import (custom_data is a separate key and must survive).
- Round-trip tests: import Latest and Legacy 2 fixtures, export, import again: identical notes, fields, templates, scheduling state.

## 9. Storage and sync
### 9.1 Firestore (synced: content + progress)
```
users/{uid}/decks/{deckId}
users/{uid}/deckConfigs/{id}
users/{uid}/noteTypes/{id}        (fields, templates, css, original Anki ids, updatedAt)
users/{uid}/notes/{noteId}        (guid, noteTypeId, fields, tags, mod, updatedAt)
users/{uid}/cards/{cardId}        (deckId, noteId, ord, fsrs state, due ms, queue flags, flag, lapses,
                                   lastReview, updatedAt, ankiData (raw cards.data JSON),
                                   revlog: array of {t, rating, state, elapsed, duration, ivl, lastIvl,
                                   difficulty, stability, type, fixedIvl?, keepCounts?}, _rl)
users/{uid}/aiCache/{hash}
users/{uid}/settings/main         (incl. freezePeriods: [{start, end|null}], catchUpDays)
users/{uid}/audio/{id}            (pronunciation recordings, §11.1; read live, not synced)
users/{uid}/meta/push             (reminders, §12.1; read live)
users/{uid}/meta/streak           (cleared study days, §12.0; arrayUnion)
```
- Card due and lastReview are study-clock times (section 3.1); revlog t is real time.
- Keep Anki ids (note id, guid, card id, note type id, deck id) so re-import and export stay consistent.
- Free tier budget: 20k writes/day, 50k reads/day. One write per note and per card on import, one write per review, no per-entry revlog documents.
- Import writes in batches of max 500 ops with progress. If an import would exceed a configurable daily write budget (default 15k), pause, save a checkpoint, and resume on a later day.
- firestore.rules: read/write only when request.auth.uid == uid and the uid is in ALLOWED_UIDS (rules generated at deploy time). Updates: last write wins by updatedAt (except cards and aiCache) and must come from the same or a newer data version (`_v`, `_at` = server time; CLAUDE.md, Sync versions). firestore.indexes.json for per-deck due queries.
- Minimize reads: rely on the persistent cache, no listener on the whole cards collection, per-deck due queries.
- Conflicts on note content: last write wins by updatedAt. Conflicts on scheduling: revlog replay (section 3).
- Sync indicator in the UI: online, offline, pending writes.
### 9.2 Media (v1: local only)
- Media from an imported .apkg is stored in IndexedDB keyed by sha1, with the original filename. [sound:] and <img> render from there. No sync between devices.
- Media references are stored as filename + sha1, so a later move to Cloud Storage needs no schema change.

## 10. PWA
- manifest.webmanifest: name, short_name, icons 192/512 + maskable, display standalone, theme color. apple-touch-icon, iOS meta tags, safe-area insets.
- Service worker precaches the app shell and the sql.js wasm; full offline use after first load. Call navigator.storage.persist().
- iOS has no background sync: sync on launch, focus and visibilitychange.
- Responsive. Phone: answer buttons at the bottom, one-hand use. Desktop shortcuts: Space show answer, 1-4 ratings, E edit, Ctrl+Z undo, A AI panel, Ctrl+1..4 flag, @ suspend, - bury.
- Light / dark / system theme.

## 11. AI assistant
- Panel available after showing the answer and in the editor. Actions: "Explain usage", "More examples", "Kanji breakdown" (meaning and on/kun readings of each kanji in the word; shown only when the card has kanji, always in the editor), "Ask your own question" (free text, multi-turn within one card). The buttons follow the deck's studied language: Polish and English have "Forms" (grammar) instead of the kanji breakdown; leeches get "Improve" (CLAUDE.md, AI presets and Study languages).
- Context sent: deck name, card kind, field names, plain-text field values (HTML and media stripped), answer language from settings (PL / EN / JA).
- netlify/functions/ai.mjs:
  - verify the Firebase ID token with jose against the Google securetoken JWKS (check aud = FIREBASE_PROJECT_ID, iss, exp);
  - allow only uids listed in ALLOWED_UIDS;
  - call Gemini REST generateContent with GEMINI_TEXT_API_KEY (a free-tier key; no paid Gemini key); models GEMINI_MODEL ("strong", Flash) and optional GEMINI_FALLBACK_MODEL ("lite", Flash-Lite), each a comma-separated list best first (free-tier daily quotas are per model and per project), picked by src/core/ai/models.js: automatic = Explain / More examples on lite, Kanji breakdown / own questions on strong; manual choice in Settings (Automatic / Flash / Flash Lite; Flash Lite never falls back to Flash). A 429 (quota) or 503 (busy after one retry) moves to the next model in the chain; the answer says which model replied;
  - return markdown; map HTTP 429 to a clear user message.
- Cache answers of the preset actions in aiCache, keyed by hash(noteId + action + language + field content). "Regenerate" bypasses the cache.
- "Save to note" appends the answer to a chosen field (synced like any edit).
- AI needs a connection; the panel shows an offline state instead of failing silently.

### 11.0 Add with AI
- On the Add screen, the user describes in free text what they heard or want to learn; the model proposes notes, one per item (at most 10), which the user reviews, edits and saves one by one or all at once. Follow-up messages change the list ("use kanji in the second one").
- Only decks marked in their options take part (Deck options > Add with AI: all / words / phrases / grammar). Without a marked deck the panel says so before anything is typed.
- Each deck gets the general card types of its study language: Japanese (Japanese, Reading, Romaji, English, Topic, Notes), Polish and English (Word, Pronunciation, Meaning, Grammar, Example, ExampleMeaning, Topic, Notes). Note types are created on first save. A word is a Recognition and a Production note; the Production card waits 3 days after its Recognition card is first studied (changeable per word in the preview).
- The model sees the deck's existing notes (word | meaning | topic) and warns about duplicates; new notes go to the end of the deck in the order they are added. Meanings are written in the AI answer language; Pronunciation is katakana for learners who read Japanese, else IPA.

### 11.1 Pronunciation
- Two speaker buttons on the answer side (Study, keys R / Shift+R) and in the editor preview: pink = female voice, blue = male voice. They read the card's word in the deck's studied language: for Japanese the Japanese field with its kana reading as an SSML alias, so the card's reading is used; for Polish and English the word field in Latin script (CLAUDE.md, Study languages).
- netlify/functions/tts.mjs (/api/tts): same token + ALLOWED_UIDS checks as /api/ai; Azure AI Speech REST (AZURE_SPEECH_KEY, AZURE_SPEECH_REGION; free tier F0, a 429 over the quota bills nothing; a refused key, e.g. a disabled Azure subscription, is reported as such); returns MP3.
- Each button's recording is made once and kept: local media store + users/{uid}/audio/{id} (id = hash of text, reading, button, version), so every device replays it. ↻ records the last played button again.
- The Azure voice of each button is an account setting shared by all devices (defaults Nanami / Keita); a new voice applies to new recordings. Each button's device voice (Web Speech API) is chosen per device and only reads offline or when Azure fails.
- The assistant's answers offer "Read aloud": the Japanese of the text selected in the answer (the usual system selection), else of the whole answer, in the female button's voice, made for the session and not stored.

## 12. Settings and stats
- Settings: desired retention, daily limits, AI answer language, AI model (automatic / Flash / Flash Lite), interface language (English / Polski / 日本語, per device, the app reloads), theme, audio autoplay, daily import write budget, freeze / unfreeze / "I was away since", catch-up window (days).
- Stats v1: reviews per day (last 30 days), true retention, cards by state (new / learning / review / suspended), forecast of due cards for the next 14 days. Frozen days are excluded from per-day charts and shown as a marked gap.

### 12.0 Study streak
- A study day (04:00 in the collection zone) counts when it is cleared: at least one answer that day and no reviews left on the deck list (deck limits and the backlog recovery cap apply; learning steps and new cards are not required). A day with nothing due is cleared by one answer.
- A day a freeze covered for at least half is skipped: it neither extends nor breaks the streak (also for "I was away since"). Today does not break the streak until it is over.
- Cleared days are stored in users/{uid}/meta/streak (`days`, day numbers, written with arrayUnion; local-only mode: this device). New users start at 0; `__hashi.seedStreak('YYYY-MM-DD')` (dev) marks days up to yesterday.
- Shown in the top bar on every screen, left of the sync status (🔥, ❄️ while frozen, hidden at 0, links to Stats; `shell.setStreak`) and a tile in Stats (current and best).

### 12.1 Study reminders
- Settings → Notifications. Shared per account: on/off, weekdays, one or more hours a day (device time zone), condition ("only when cards are waiting" / "always"). Per device: enable / disable push on this device, send a test notification.
- Stored in users/{uid}/meta/push (settings, one subscription per device, card forecast, lastSent). Not a synced collection: read live, written field by field.
- The app stores a forecast: cards waiting for each of the next 14 days at the first chosen hour, and today at every chosen hour (deck-list counts, assuming no study until then), recomputed after studying, when the app goes to the background and when settings change.
- netlify/functions/reminders.mjs runs hourly: for each ALLOWED_UIDS account it applies src/core/reminders/reminders.js (chosen day; each chosen hour has a window of up to 3 hours, ending at the next chosen hour; one reminder per hour slot, lastSent = "yyyy-mm-dd@hh"; with "only when cards are waiting", skip a day the forecast says is empty; no forecast for the day = send). Firestore over REST with a service account (JWT signed by jose), push with web-push and VAPID keys. Expired subscriptions (404/410) are removed.
- /api/push-test (Firebase ID token, ALLOWED_UIDS) sends today's text to the account's devices.
- Text in the interface language (settings.lang, kept in step with the UI language). iPhone: only in the app added to the Home Screen (iOS 16.4+).
- Tone (shared setting): calm (counts only) or ambitious (default). Ambitious: a regular reminder names the streak (from 2 days) and the minutes left (median answer time); the forecast carries a streak snapshot {n, day, cleared, frozen, secPerCard}. A rescue reminder comes every day at the rescue hour (4-23, default 20, one time field) when the streak is at least 3 days, today is not cleared and nothing is frozen; three texts rotate by date; it replaces a regular reminder in the same hour. On the eve of 7, 30, 50, 100, 200, 365 and every 100 after, the title names the milestone. No message after a streak is lost.

## 13. Non-goals for v1
Multi-user, sharing, AnkiWeb sync, add-ons, .colpkg, CSV import, merge note types, change note type, find and replace, set due date, MathJax, image occlusion, audio recording, media sync, media in the editor. (The FSRS optimizer and repositioning new cards were added later: §3, §6.)

## 14. Repo
- netlify.toml: build "npm run build", publish "dist", functions "netlify/functions", SPA fallback redirect.
- firestore.rules, firestore.indexes.json, firebase.json (rules deploy only).
- .env.example with every variable the app and the functions read (docs/SETUP.md explains each).
- .gitignore: .env, node_modules, dist, /fixtures, .firebaserc.
- README: what Hashi is and why, features, quick start, development, credits, license. docs/SETUP.md: Firebase, Netlify, Gemini, Azure, reminders, iOS install.
- CLAUDE.md: architecture summary, commands, conventions, key mechanisms. Update it with every change of architecture.

## 15. Working rules
- No dependency outside section 2 without a discussion first.
- When the spec is ambiguous, ask instead of choosing silently, and list the assumptions of a change.
- Small modules. Scheduler, template renderer, card generation and apkg code are pure functions, independent of UI and storage.
- All storage access goes through the storage interface; UI never calls Firestore directly.
- When an Anki format or behavior detail is uncertain, read the Anki source or the manual (docs.ankiweb.net) instead of assuming. Verify against real exports (tests/core/apkg/fixtures.test.js runs on files in /fixtures when present).
- Never commit secrets. Keys (Gemini, Azure, VAPID, the Firebase service account) live only in Netlify env vars and local .env.
- Conventional commit messages. A branch per change, merged to main after review.
- Code, comments and commit messages in English. UI text in src/strings: en.js (source), pl.js and ja.js with the same keys; index.js picks the table from the per-device setting.
- Every UI decision is checked against section 1. If a feature needs more than one level of dialogs, propose a simpler alternative.
