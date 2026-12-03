/**
 * App-wide context passed to screens: the collection service and navigation.
 */

/**
 * @typedef {object} AppContext
 * @property {import('../services/collection.js').CollectionService} col
 * @property {import('../storage/media-store.js').MediaStore} media   local media (this device only)
 * @property {import('../storage/checkpoint-store.js').CheckpointStore} checkpoints  paused imports
 * @property {{email: string, signOut: () => Promise<void>, getIdToken: () => Promise<string>} | null} account  null in local-only mode
 * @property {import('../services/ai.js').AiService} ai  AI assistant (unavailable without an account)
 * @property {import('../services/streak.js').StreakService} streak  study streak (cleared days)
 * @property {import('../services/reminders.js').ReminderService} reminders  study reminders (unavailable without an account)
 * @property {import('../services/ai-add.js').AiAdd} aiAdd  "Add with AI" (needs an account)
 * @property {import('../services/tts.js').TtsService} tts  pronunciation by Azure AI Speech (needs an account)
 * @property {import('../services/pron.js').PronService} pron  pronunciation check (speech model on this device)
 * @property {import('../services/optimize.js').Optimizer} optimizer  FSRS parameter optimization (needs an account)
 * @property {(path: string) => void} navigate
 * @property {() => void} refreshTheme
 */

export {};
