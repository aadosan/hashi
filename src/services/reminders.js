/**
 * Study reminders (SPEC §12.1).
 *
 * Settings are one set per account in users/{uid}/meta/push; permission and the
 * push subscription belong to each device (that is how web push works: the
 * browser of each device issues its own endpoint). The app keeps a card
 * forecast in the same document so the hourly function can tell whether there
 * is anything to study.
 *
 * Everything here is optional: without an account, permission, PushManager or
 * a connection the app works as before.
 */
import { normalizeSettings } from '../core/reminders/reminders.js';
import { computeForecast } from '../core/reminders/forecast.js';

/** @typedef {import('../storage/firestore/push-doc.js').PushDoc} PushDoc */
/** @typedef {import('../storage/firestore/push-doc.js').PushDocData} PushDocData */
/** @typedef {import('../core/reminders/reminders.js').ReminderSettings} ReminderSettings */
/** @typedef {'ios-browser' | 'unsupported' | 'denied' | 'default' | 'granted-off' | 'on'} DeviceState */
/** @typedef {'iosApp' | 'iosSafari' | 'computer' | 'android'} DeviceKind */

const DEVICE_KEY = 'pushDevice';

/** @param {string} key */
function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string | null} value */
function writeLocal(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

/** @param {string} base64 */
function base64UrlToBytes(base64) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** Short stable id of a subscription endpoint. @param {string} endpoint */
export async function subscriptionId(endpoint) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(buf)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () =>
  /** @type {any} */ (navigator).standalone === true ||
  window.matchMedia?.('(display-mode: standalone)').matches;
const supported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** @returns {DeviceKind} */
function deviceKind() {
  if (isIos()) return isStandalone() ? 'iosApp' : 'iosSafari';
  return /Android/.test(navigator.userAgent) ? 'android' : 'computer';
}

/**
 * @param {{
 *   pushDoc: PushDoc | null,
 *   col: import('./collection.js').CollectionService,
 *   streak?: import('./streak.js').StreakService | null,
 *   getIdToken: (() => Promise<string>) | null,
 *   vapidPublicKey: string,
 *   language: import('../core/reminders/reminders.js').ReminderLanguage,
 *   deviceLabel: (kind: DeviceKind) => string,
 *   now?: () => number,
 *   fetchImpl?: typeof fetch,
 *   testEndpoint?: string,
 * }} deps
 */
export function createReminderService(deps) {
  const now = deps.now ?? (() => Date.now());
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const testEndpoint = deps.testEndpoint ?? '/api/push-test';
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** @type {PushDocData | null | undefined} undefined until the first read */
  let remote;
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let refreshed = false;
  let lastForecastJson = '';

  const settings = () => normalizeSettings(remote?.settings);

  /** @param {Partial<ReminderSettings>} patch */
  async function saveSettings(patch) {
    if (!deps.pushDoc) return 'pending';
    const next = { ...settings(), ...patch, lang: deps.language, timeZone };
    remote = { ...remote, settings: next };
    for (const l of listeners) l();
    const r = await deps.pushDoc.saveSettings(next).catch((e) => {
      console.warn('[reminders] saving settings failed', e);
      return /** @type {const} */ ('error');
    });
    refreshForecast();
    return r;
  }

  /** Recompute the card forecast and store it if it changed. */
  async function refreshForecast() {
    if (!deps.pushDoc || !remote?.settings) return;
    try {
      const s = settings();
      const [snap, colSettings] = await Promise.all([deps.col.snapshot(), deps.col.getSettings()]);
      const forecast = computeForecast({
        cards: snap.cards,
        decks: snap.decks,
        configs: snap.configs,
        periods: colSettings.freezePeriods,
        catchUpDays: colSettings.catchUpDays,
        recovery: colSettings.recovery,
        hours: s.hours,
        rescueHour: s.tone === 'ambitious' ? s.rescueHour : null,
        timeZone: s.timeZone,
        now: now(),
      });
      if (deps.streak) forecast.streak = await deps.streak.snapshot(snap.cards);
      const json = JSON.stringify([forecast.days, forecast.slots, forecast.streak]);
      if (
        json === lastForecastJson ||
        json ===
          JSON.stringify([
            remote?.forecast?.days,
            remote?.forecast?.slots,
            remote?.forecast?.streak,
          ])
      )
        return;
      lastForecastJson = json;
      await deps.pushDoc.saveForecast(forecast);
    } catch (e) {
      console.warn('[reminders] forecast failed', e);
    }
  }

  /** @param {PushSubscription} sub */
  async function storeSubscription(sub) {
    const json = sub.toJSON();
    const id = await subscriptionId(/** @type {string} */ (json.endpoint));
    await /** @type {PushDoc} */ (deps.pushDoc).addSubscription(id, {
      endpoint: /** @type {string} */ (json.endpoint),
      keys: /** @type {any} */ (json.keys),
      device: deps.deviceLabel(deviceKind()),
      createdAt: now(),
    });
    writeLocal(DEVICE_KEY, id);
    return id;
  }

  /** @param {string} id */
  const hasSubscription = (id) => Boolean(remote?.subscriptions?.[id]);

  /** @param {ServiceWorkerRegistration} reg */
  const subscribe = (reg) =>
    reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(deps.vapidPublicKey),
    });

  /**
   * Once per launch: this device had notifications on, but its subscription is
   * missing from the document. Either the push service replaced the endpoint
   * (store the new one, drop the old one), or the server removed it as expired
   * (404/410: that endpoint is dead, so ask for a new one instead of storing it
   * again). No permission prompt: permission is already granted.
   */
  async function refreshDevice() {
    const stored = readLocal(DEVICE_KEY);
    if (refreshed || !remote || !supported() || Notification.permission !== 'granted' || !stored)
      return;
    refreshed = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const id = await subscriptionId(sub.endpoint);
        if (hasSubscription(id)) return;
        if (id === stored) {
          await sub.unsubscribe();
          sub = null;
        }
      }
      const newId = await storeSubscription(sub ?? (await subscribe(reg)));
      if (stored !== newId && hasSubscription(stored))
        await /** @type {PushDoc} */ (deps.pushDoc).removeSubscription(stored);
    } catch (e) {
      console.warn('[reminders] refreshing the subscription failed', e);
    }
  }

  /** @type {(() => void) | null} */
  let unwatch = null;

  return {
    available: deps.pushDoc !== null,
    settings,
    /** Cards per date, for the preview. */
    forecast: () => remote?.forecast ?? null,

    /** @param {() => void} cb  called on every change of the document @returns {() => void} */
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    /** Start reading the document (once, after sign-in). */
    start() {
      if (!deps.pushDoc || unwatch) return;
      unwatch = deps.pushDoc.watch((data) => {
        remote = data ?? {};
        for (const l of listeners) l();
        refreshDevice();
        // reminders come in the interface language: the server reads settings.lang
        if (data?.settings && normalizeSettings(data.settings).lang !== deps.language)
          saveSettings({});
        else refreshForecast();
      });
    },

    saveSettings,
    refreshForecast,

    /** @returns {Promise<DeviceState>} */
    async deviceState() {
      if (!supported()) return isIos() && !isStandalone() ? 'ios-browser' : 'unsupported';
      if (Notification.permission === 'denied') return 'denied';
      if (Notification.permission !== 'granted') return 'default';
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && (await reg.pushManager.getSubscription());
      if (!sub) return 'granted-off';
      return hasSubscription(await subscriptionId(sub.endpoint)) ? 'on' : 'granted-off';
    },

    /** @returns {Promise<'ok' | 'denied' | 'failed'>} */
    async enable() {
      // iOS: requestPermission must run inside the tap, before any await
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return 'denied';
      try {
        const reg = await navigator.serviceWorker.ready;
        await storeSubscription(
          (await reg.pushManager.getSubscription()) ?? (await subscribe(reg)),
        );
        return 'ok';
      } catch (e) {
        console.warn('[reminders] registering failed', e);
        return 'failed';
      }
    },

    async disable() {
      // clear the marker first: removing the entry fires a snapshot, and
      // refreshDevice() with the marker still set would subscribe again
      const stored = readLocal(DEVICE_KEY);
      writeLocal(DEVICE_KEY, null);
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg && (await reg.pushManager.getSubscription());
        const id = sub ? await subscriptionId(sub.endpoint) : stored;
        if (sub) await sub.unsubscribe();
        if (id) await /** @type {PushDoc} */ (deps.pushDoc).removeSubscription(id);
        if (stored && stored !== id)
          await /** @type {PushDoc} */ (deps.pushDoc).removeSubscription(stored);
      } catch (e) {
        console.warn('[reminders] disabling failed', e);
      }
    },

    /** @returns {Promise<{sent: number} | null>} null when the request failed */
    async sendTest() {
      try {
        if (!deps.getIdToken) return null;
        await refreshForecast();
        const token = await deps.getIdToken();
        const res = await fetchImpl(testEndpoint, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        console.warn('[reminders] test failed', e);
        return null;
      }
    },
  };
}

/** @typedef {ReturnType<typeof createReminderService>} ReminderService */
