/**
 * Global settings (settings/main). Freeze periods live here (SPEC §3.1).
 */
import { DEFAULT_CATCH_UP_DAYS, wholeDaysEnd } from '../core/sched/freeze.js';
import {
  DEFAULT_STUDY_LANGUAGE,
  isStudyLanguage,
  voicesByLanguage,
} from '../core/lang/languages.js';

/** @typedef {import('../core/lang/languages.js').StudyLanguage} StudyLanguage */

/**
 * @typedef {object} Settings
 * @property {'main'} id
 * @property {'system' | 'light' | 'dark'} theme
 * @property {'PL' | 'EN' | 'JA'} aiLanguage
 * @property {import('../core/ai/models.js').AiModelChoice} aiModel
 * @property {boolean} aiKatakana  the assistant and "Add with AI" give the pronunciation of a
 *   studied language other than Japanese in katakana (learners who read Japanese)
 * @property {boolean} audioAutoplay
 * @property {Record<StudyLanguage, Record<import('../core/ai/tts.js').VoiceSlot, string>>} ttsVoices
 *   Azure voice of the female and the male speaker button per study language
 *   (core/lang/languages.js), shared by all devices
 * @property {StudyLanguage} studyLanguage  language of decks that do not set one (Deck.language)
 * @property {boolean} loadBalancer  pick review days by workload (Anki's load balancer, on by default)
 * @property {number} importWriteBudget
 * @property {import('../core/sched/clock.js').FreezePeriod[]} freezePeriods
 * @property {number} catchUpDays
 * @property {import('../core/sched/recovery.js').RecoveryPlan | null} recovery  backlog recovery plan
 * @property {number | null} lastDeckId
 * @property {string | null} timeZone  IANA zone the study days are counted in (core/sched/day.js),
 *   set once from the first device so all devices replay the same days
 * @property {number} updatedAt
 */

/** @returns {Settings} */
export function defaultSettings() {
  return {
    id: 'main',
    theme: 'system',
    aiLanguage: 'EN',
    aiModel: 'auto',
    aiKatakana: false,
    audioAutoplay: true,
    ttsVoices: voicesByLanguage(null),
    studyLanguage: DEFAULT_STUDY_LANGUAGE,
    loadBalancer: true,
    importWriteBudget: 15000,
    freezePeriods: [],
    catchUpDays: DEFAULT_CATCH_UP_DAYS,
    recovery: null,
    lastDeckId: null,
    timeZone: null,
    updatedAt: 0,
  };
}

/**
 * Fill missing keys (settings written by older versions).
 * @param {Partial<Settings> | undefined} doc
 * @returns {Settings}
 */
export function withDefaults(doc) {
  // ttsVoice: the Gemini voice before Azure
  const { ttsVoice: _gemini, ...rest } = /** @type {any} */ (doc ?? {});
  const s = { ...defaultSettings(), ...rest, id: 'main' };
  // ttsVoices: one Japanese pair {f, m} before languages
  s.ttsVoices = voicesByLanguage(rest.ttsVoices);
  if (!isStudyLanguage(s.studyLanguage)) s.studyLanguage = DEFAULT_STUDY_LANGUAGE;
  // freezes ended before 1.0.0 kept part of a day and moved the 04:00 rollover for good
  s.freezePeriods = (s.freezePeriods ?? []).map((p) =>
    p.end === null ? p : { start: p.start, end: wholeDaysEnd(p.start, p.end) },
  );
  return s;
}
