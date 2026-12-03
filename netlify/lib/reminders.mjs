/**
 * Sending study reminders (SPEC §12.1), independent of Firestore and web-push:
 * both come in as `store` and `send`, so tests pass fakes.
 *
 * store: {
 *   getPushDoc(uid): document users/{uid}/meta/push | null
 *   getStreakDays?(uid): cleared study days from users/{uid}/meta/streak
 *   markSent(uid, dateKey): void
 *   removeSubscription(uid, subId): void
 * }
 * send(subscription, payloadString): Promise, rejects with .statusCode
 */
import {
  countsOn,
  countsTotal,
  decide,
  localParts,
  milestone,
  normalizeSettings,
  streakAt,
  streakDate,
  STREAK_TEXT_MIN,
} from '../../src/core/reminders/reminders.js';
import { strings as en } from '../../src/strings/en.js';
import { strings as pl } from '../../src/strings/pl.js';
import { strings as ja } from '../../src/strings/ja.js';

const TEXTS = { en, pl, ja };

/** The push service says this subscription is gone (app removed, permission revoked). */
const GONE = new Set([404, 410]);

/**
 * @typedef {object} StreakContext
 * @property {'regular' | 'rescue'} kind
 * @property {{n: number, cleared: boolean} | null} streak  null: no streak text
 * @property {string} dateKey
 * @property {number} [secPerCard]
 */

/**
 * The rescue text of a date: the same all day, another one the next day.
 * @param {string} dateKey
 * @param {number} variants
 */
const variantOf = (dateKey, variants) =>
  [...dateKey].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % variants;

/**
 * Notification text in the language of the settings.
 * @param {any} settings
 * @param {import('../../src/core/reminders/reminders.js').Counts | null} counts  null: unknown
 * @param {StreakContext} [d]  the decision: a streak text when it carries a streak
 */
export function reminderMessage(settings, counts, d) {
  const t = TEXTS[normalizeSettings(settings).lang].reminders;
  if (d?.streak) {
    const { n } = d.streak;
    const next = n + 1;
    const reviews = counts?.review ?? 0;
    const min = Math.max(1, Math.round((reviews * (d.secPerCard ?? 8)) / 60));
    const s = t.streak;
    const base =
      d.kind === 'rescue'
        ? s.rescue[variantOf(d.dateKey, s.rescue.length)](n, reviews, min, next)
        : { title: s.title(n), body: s.body(reviews, next, min) };
    return {
      title: milestone(next) ? s.milestone(next) : base.title,
      // nothing due: the day is cleared by any answer
      body: counts && reviews === 0 ? s.oneAnswer(next) : base.body,
      url: '/',
    };
  }
  return {
    title: t.notifyTitle,
    body: counts && countsTotal(counts) > 0 ? t.notifyBody(counts) : t.notifyGeneric,
    url: '/',
  };
}

/**
 * Test notification: today's text, without the day / hour / condition checks.
 * @param {any} doc
 * @param {number} now
 */
export function testMessage(doc, now) {
  const s = normalizeSettings(doc?.settings);
  const t = localParts(now, s.timeZone);
  // the current slot, or the first one before it starts
  const hour = s.hours.filter((h) => h <= t.hour).at(-1) ?? s.hours[0];
  const st =
    s.tone === 'ambitious'
      ? streakAt(doc?.forecast?.streak, streakDate(now, doc?.forecast?.streak, s.timeZone))
      : null;
  const m = reminderMessage(s, countsOn(doc?.forecast, t.dateKey, hour), {
    kind: 'regular',
    streak: st && !st.cleared && !st.frozen && st.n >= STREAK_TEXT_MIN ? st : null,
    dateKey: t.dateKey,
    secPerCard: doc?.forecast?.streak?.secPerCard,
  });
  return { ...m, title: TEXTS[s.lang].reminders.testPrefix + m.title };
}

/**
 * @param {{
 *   store: any,
 *   send: (sub: any, payload: string) => Promise<unknown>,
 *   uid: string,
 *   subscriptions: Record<string, any> | undefined,
 *   message: {title: string, body: string, url: string},
 *   log?: (msg: string) => void,
 * }} o
 */
export async function deliver({ store, send, uid, subscriptions, message, log = () => {} }) {
  const payload = JSON.stringify(message);
  let sent = 0;
  let removed = 0;
  let failed = 0;
  for (const [subId, sub] of Object.entries(subscriptions ?? {})) {
    try {
      await send(sub, payload);
      sent += 1;
    } catch (e) {
      const status = /** @type {any} */ (e)?.statusCode;
      if (GONE.has(status)) {
        // retrying will not help: drop the entry
        await store.removeSubscription(uid, subId);
        removed += 1;
        log(`${uid}: subscription ${subId} expired (${status}), removed`);
      } else {
        failed += 1;
        log(`${uid}: sending to ${subId} failed: ${status ?? /** @type {any} */ (e)?.message}`);
      }
    }
  }
  return { sent, removed, failed };
}

/**
 * @param {{
 *   store: any,
 *   send: (sub: any, payload: string) => Promise<unknown>,
 *   uids: string[],
 *   now: number,
 *   log?: (msg: string) => void,
 * }} o
 */
export async function runReminders({ store, send, uids, now, log = () => {} }) {
  const report = [];
  for (const uid of uids) {
    try {
      report.push(await remindOne({ store, send, uid, now, log }));
    } catch (e) {
      // one account's failure must not stop the others this hour
      log(`[reminders] ${uid}: ${e instanceof Error ? e.message : e}`);
      report.push({ uid, send: false, reason: 'error' });
    }
  }
  return report;
}

/**
 * @param {{store: any, send: (sub: any, payload: string) => Promise<unknown>, uid: string, now: number, log: (msg: string) => void}} o
 */
async function remindOne({ store, send, uid, now, log }) {
  const doc = await store.getPushDoc(uid);
  const subs = doc?.subscriptions ?? {};
  if (!Object.keys(subs).length) return { uid, send: false, reason: 'no-subscriptions' };
  // the cleared days, not only the forecast: a device that cleared today may
  // have been overwritten by an older forecast from another device
  const clearedDays = (await store.getStreakDays?.(uid).catch(() => [])) ?? [];
  const d = decide({
    now,
    settings: doc.settings,
    forecast: doc.forecast,
    lastSent: doc.lastSent,
    clearedDays,
  });
  if (!d.send) return { uid, send: false, reason: d.reason };
  const message = reminderMessage(doc.settings, d.counts, {
    kind: d.kind,
    streak: d.streak,
    dateKey: d.dateKey,
    secPerCard: doc.forecast?.streak?.secPerCard,
  });
  const r = await deliver({ store, send, uid, subscriptions: subs, message, log });
  // mark the day only after a real delivery: if everything failed for a
  // transient reason, the next hour of the window tries again
  if (r.sent > 0) await store.markSent(uid, d.slot);
  return { uid, send: true, slot: d.slot, body: message.body, ...r };
}
