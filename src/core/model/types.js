/**
 * Shared data model (JSDoc only). Mirrors Anki's model; ids are Anki-style
 * millisecond integers so import and export stay consistent.
 * Times marked "study" are on the study clock (core/sched/clock.js); "real" are wall-clock ms.
 */

/**
 * @typedef {object} FieldDef
 * @property {string} name
 * @property {boolean} [sticky]
 * @property {boolean} [rtl]
 * @property {string} [font]
 * @property {number} [size]
 */

/**
 * @typedef {object} TemplateDef
 * @property {string} name
 * @property {string} qfmt
 * @property {string} afmt
 */

/**
 * Anki's OriginalStockKind (proto/anki/notetypes.proto): 0 unknown, 1 basic,
 * 2 basic and reversed, 3 basic optional reversed, 4 basic typing, 5 cloze.
 * @typedef {0 | 1 | 2 | 3 | 4 | 5 | 6} StockKind
 */

/**
 * @typedef {object} NoteType
 * @property {number} id
 * @property {string} name
 * @property {'normal' | 'cloze'} kind
 * @property {FieldDef[]} fields
 * @property {TemplateDef[]} templates
 * @property {string} css
 * @property {number} sortField        index into fields
 * @property {StockKind} stockKind
 * @property {number} updatedAt        real ms
 * @property {Record<string, unknown>} [anki]  unknown Anki config kept for export
 * @property {{noteTypeId: number, days: number} | null} [waitFor]  new cards of this type wait
 *   until the matching note of that type (same first field) was first studied `days` ago
 */

/**
 * @typedef {object} Note
 * @property {number} id
 * @property {string} guid
 * @property {number} noteTypeId
 * @property {string[]} fields         HTML, in note type field order
 * @property {string[]} tags
 * @property {number} mod              Anki mtime, seconds
 * @property {number} updatedAt        real ms
 * @property {'ai'} [source]           made by "Add with AI" (the editor offers the assistant)
 */

/**
 * FSRS state as in ts-fsrs: 0 new, 1 learning, 2 review, 3 relearning.
 * @typedef {0 | 1 | 2 | 3} FsrsState
 */

/**
 * One review. `t` is real time and doubles as the entry id.
 * `rating` 0 = manual (reset), 1-4 = Again..Easy. `state` is the FSRS state
 * before the answer. `type` is Anki's revlog type: 0 learn, 1 review,
 * 2 relearn, 3 filtered, 4 manual, 5 rescheduled. `ivl`/`lastIvl` use Anki's
 * convention: days if positive, seconds if negative.
 * @typedef {object} RevlogEntry
 * @property {number} t
 * @property {0 | 1 | 2 | 3 | 4} rating
 * @property {FsrsState} state
 * @property {0 | 1 | 2 | 3 | 4 | 5} type
 * @property {number} elapsed          study days since previous review (study clock, rollover hour)
 * @property {number} duration         ms spent answering
 * @property {number} ivl
 * @property {number} lastIvl
 * @property {number} difficulty       after the answer
 * @property {number} stability        after the answer
 * @property {boolean} [keepCounts]     reset entries: reps and lapses were kept
 * @property {boolean} [fixedIvl]       ivl was chosen by the load balancer; replay keeps it
 */

/**
 * @typedef {object} Card
 * @property {number} id
 * @property {number} noteId
 * @property {number} deckId
 * @property {number} ord
 * @property {FsrsState} state
 * @property {number} due              study ms
 * @property {number} stability
 * @property {number} difficulty
 * @property {number} scheduledDays
 * @property {number} learningSteps
 * @property {number} reps
 * @property {number} lapses
 * @property {number | null} lastReview  study ms
 * @property {number} position         new-card order
 * @property {boolean} suspended
 * @property {number | null} buriedDay  study day index; buried while it equals today
 * @property {0 | 1 | 2 | 3 | 4} flag   0 none, 1 red, 2 orange, 3 green, 4 blue
 * @property {RevlogEntry[]} revlog
 * @property {string | null} ankiData  raw cards.data JSON from import
 * @property {BaseState} [baseState]  starting state for replay (imported without history)
 * @property {{card: number, days: number}} [waitFor]  new card held back until `card` was first
 *                                    studied `days` ago (AI-added Production after Recognition)
 * @property {number} updatedAt        real ms
 * @property {number} [_rl]            Firestore: revlog length the stored state was computed
 *                                    from (set on every write; services/sync.js)
 */

/**
 * Scheduling state a replay starts from, for cards imported with an FSRS state
 * but without usable revlog. `at` is the real time it was taken (entries up to
 * then are history only).
 * @typedef {object} BaseState
 * @property {number} at
 * @property {FsrsState} state
 * @property {number} due
 * @property {number} stability
 * @property {number} difficulty
 * @property {number} scheduledDays
 * @property {number} learningSteps
 * @property {number} reps
 * @property {number} lapses
 * @property {number | null} lastReview
 */

/**
 * @typedef {object} Deck
 * @property {number} id
 * @property {string} name             "Parent::Child"
 * @property {number} configId
 * @property {import('../lang/languages.js').StudyLanguage} [language]  studied in this deck and
 *                                    its subdecks; absent: the parent's, else Settings.studyLanguage
 * @property {'all' | 'vocab' | 'phrase' | 'grammar'} [aiRole]  "Add with AI" may add to this deck:
 *                                    any kind of note, or only words / phrases / grammar points
 * @property {number} updatedAt
 */

/**
 * @typedef {object} DeckConfig
 * @property {number} id
 * @property {string} name
 * @property {number} desiredRetention
 * @property {number} newPerDay
 * @property {number} reviewsPerDay
 * @property {string[]} learningSteps    e.g. ["1m", "10m"]
 * @property {string[]} relearningSteps
 * @property {number} maximumInterval    days
 * @property {boolean} buryNew
 * @property {boolean} buryReviews
 * @property {number} leechThreshold
 * @property {number[]} [easyDays]      7 levels, Monday first: 1 normal, 0.5 reduced, 0 minimum
 *                                      (Anki easy_days_percentages; missing = all normal)
 * @property {boolean} [easyDaysNewCards] easy days also cut the new-card limit (reduced half, minimum none)
 * @property {number[] | null} [newPerWeekday] new cards per weekday, Monday first; replaces newPerDay when set
 * @property {number[]} [fsrsParams]     21 optimized FSRS-6 parameters (missing = defaults; Anki fsrs_params_6)
 * @property {boolean} [fsrsAutoOptimize] optimize automatically about monthly (missing = on)
 * @property {number} [fsrsOptimizedAt]  real ms of the last optimization attempt
 * @property {{rmse: number, previousRmse: number, reviews: number}} [fsrsFit]  result of the last optimization that changed the parameters
 * @property {number} updatedAt
 */

export {};
