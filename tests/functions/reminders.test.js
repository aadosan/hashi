import { describe, expect, it } from 'vitest';
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose';
import { reminderMessage, runReminders, testMessage } from '../../netlify/lib/reminders.mjs';
import { createPushTestHandler } from '../../netlify/functions/push-test.mjs';
import {
  decodeFields,
  encodeValue,
  fieldPath,
  firestoreRest,
  serviceAccountToken,
} from '../../netlify/lib/firestore-rest.mjs';

// Tuesday 2026-10-13, 18:00 in Warsaw (CEST)
const NOW = Date.UTC(2026, 9, 13, 16);
const settings = {
  enabled: true,
  days: [2],
  hours: [18],
  condition: 'due',
  lang: 'pl',
  timeZone: 'Europe/Warsaw',
};
const pushDoc = (/** @type {object} */ over = {}) => ({
  settings,
  subscriptions: {
    a1: { endpoint: 'https://push/a', keys: { p256dh: 'p', auth: 'x' } },
    b2: { endpoint: 'https://push/b', keys: { p256dh: 'p', auth: 'x' } },
  },
  forecast: { computedAt: 0, days: { '2026-10-13': { new: 10, learn: 0, review: 34 } } },
  lastSent: null,
  ...over,
});

/** @param {Record<string, any>} docs */
function fakeStore(docs) {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    getPushDoc: async (/** @type {string} */ uid) => docs[uid] ?? null,
    markSent: async (/** @type {string} */ uid, /** @type {string} */ slot) =>
      calls.push(['markSent', uid, slot]),
    removeSubscription: async (/** @type {string} */ uid, /** @type {string} */ id) =>
      calls.push(['remove', uid, id]),
  };
}

describe('reminder messages', () => {
  it('writes in the language of the settings and lists only non-zero counts', () => {
    expect(reminderMessage(settings, { new: 10, learn: 0, review: 34 })).toEqual({
      title: 'Hashi: czas na naukę',
      body: 'Do powtórki: 34, nowe: 10.',
      url: '/',
    });
    expect(reminderMessage({ ...settings, lang: 'en' }, null).body).toBe('You have cards waiting.');
    expect(reminderMessage({ ...settings, lang: 'ja' }, { new: 0, learn: 2, review: 5 }).body).toBe(
      '復習 5、学習中 2。',
    );
    expect(testMessage(pushDoc(), NOW).title).toBe('Test: Hashi: czas na naukę');
  });
});

describe('streak reminder messages', () => {
  const regular = (/** @type {number} */ n, over = {}) => ({
    kind: /** @type {const} */ ('regular'),
    streak: { n, cleared: false },
    dateKey: '2026-10-13',
    secPerCard: 21,
    ...over,
  });

  it('regular ambitious text names the streak and minutes', () => {
    const m = reminderMessage(settings, { new: 10, learn: 0, review: 34 }, regular(56));
    expect(m.title).toContain('56');
    expect(m.body).toContain('57');
    expect(m.body).toContain('~12');
  });

  it('rescue text, variant stable per date', () => {
    const d = regular(56, { kind: 'rescue' });
    const counts = { new: 0, learn: 0, review: 12 };
    const a = reminderMessage(settings, counts, d);
    expect(a.title).toContain('56');
    expect(a.body).toContain('12');
    expect(reminderMessage(settings, counts, d)).toEqual(a);
    const titles = new Set(
      ['2026-10-13', '2026-10-14', '2026-10-15'].map(
        (dateKey) => reminderMessage(settings, counts, { ...d, dateKey }).title,
      ),
    );
    expect(titles.size).toBeGreaterThan(1);
  });

  it('one answer is enough when no reviews are due', () => {
    const m = reminderMessage(
      { ...settings, lang: 'en' },
      { new: 5, learn: 0, review: 0 },
      regular(9, { kind: 'rescue' }),
    );
    expect(m.body).toBe('One answer is enough to make it day 10.');
  });

  it('milestone title on the eve of 100', () => {
    const m = reminderMessage(
      { ...settings, lang: 'en' },
      { new: 0, learn: 0, review: 3 },
      regular(99),
    );
    expect(m.title).toBe('🏆 Today you can reach 100 days in a row');
  });

  it('calm (no streak) keeps the old text', () => {
    const m = reminderMessage(
      settings,
      { new: 10, learn: 0, review: 34 },
      regular(0, { streak: null }),
    );
    expect(m).toEqual({
      title: 'Hashi: czas na naukę',
      body: 'Do powtórki: 34, nowe: 10.',
      url: '/',
    });
  });

  it('runReminders sends the rescue with the streak text', async () => {
    const store = fakeStore({
      u: pushDoc({
        settings: { ...settings, rescueHour: 18, days: [5] },
        forecast: {
          computedAt: 0,
          days: { '2026-10-13': { new: 0, learn: 0, review: 4 } },
          streak: { n: 20, day: '2026-10-13', cleared: false, frozen: false, secPerCard: 8 },
        },
      }),
    });
    /** @type {string[]} */
    const payloads = [];
    const report = await runReminders({
      store,
      send: async (_sub, payload) => void payloads.push(payload),
      uids: ['u'],
      now: NOW,
    });
    expect(report[0]).toMatchObject({ send: true, slot: '2026-10-13@18' });
    expect(JSON.parse(payloads[0]).title).toContain('20');
  });

  it('runReminders skips the rescue when meta/streak says today is cleared', async () => {
    const doc = pushDoc({
      settings: { ...settings, rescueHour: 18, days: [5] },
      forecast: {
        computedAt: 0,
        days: { '2026-10-13': { new: 0, learn: 0, review: 4 } },
        streak: { n: 20, day: '2026-10-13', cleared: false, frozen: false, secPerCard: 8 },
      },
    });
    const store = {
      ...fakeStore({ u: doc }),
      getStreakDays: async () => [Date.UTC(2026, 9, 13) / 86_400_000],
    };
    const report = await runReminders({ store, send: async () => {}, uids: ['u'], now: NOW });
    expect(report[0]).toMatchObject({ send: false });
  });
});

describe('runReminders', () => {
  it('sends to every device, marks the day and drops expired subscriptions', async () => {
    const store = fakeStore({ u1: pushDoc(), u2: pushDoc({ subscriptions: {} }) });
    /** @type {any[]} */
    const sent = [];
    const send = async (/** @type {any} */ sub, /** @type {string} */ payload) => {
      if (sub.endpoint.endsWith('/b')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      sent.push(JSON.parse(payload));
    };
    const report = await runReminders({ store, send, uids: ['u1', 'u2'], now: NOW });
    expect(sent).toEqual([
      { title: 'Hashi: czas na naukę', body: 'Do powtórki: 34, nowe: 10.', url: '/' },
    ]);
    expect(store.calls).toEqual([
      ['remove', 'u1', 'b2'],
      ['markSent', 'u1', '2026-10-13@18'],
    ]);
    expect(report[0]).toMatchObject({ send: true, sent: 1, removed: 1, failed: 0 });
    expect(report[1]).toMatchObject({ send: false, reason: 'no-subscriptions' });
  });

  it('does not mark the slot when every delivery failed, so the next hour retries', async () => {
    const store = fakeStore({ u1: pushDoc() });
    const send = async () => {
      throw Object.assign(new Error('down'), { statusCode: 500 });
    };
    const [r] = await runReminders({ store, send, uids: ['u1'], now: NOW });
    expect(r).toMatchObject({ send: true, sent: 0, failed: 2 });
    expect(store.calls).toEqual([]);
  });

  it('goes on with the other accounts when one fails', async () => {
    const store = fakeStore({ u2: pushDoc() });
    const getPushDoc = store.getPushDoc;
    store.getPushDoc = async (uid) => {
      if (uid === 'u1') throw new Error('firestore down');
      return getPushDoc(uid);
    };
    /** @type {string[]} */
    const logs = [];
    const report = await runReminders({
      store,
      send: async () => {},
      uids: ['u1', 'u2'],
      now: NOW,
      log: (m) => logs.push(m),
    });
    expect(report[0]).toMatchObject({ uid: 'u1', send: false, reason: 'error' });
    expect(report[1]).toMatchObject({ uid: 'u2', send: true, sent: 2 });
    expect(logs.some((m) => m.includes('firestore down'))).toBe(true);
  });

  it('skips a day with nothing to study', async () => {
    const empty = { computedAt: 0, days: { '2026-10-13': { new: 0, learn: 0, review: 0 } } };
    const store = fakeStore({ u1: pushDoc({ forecast: empty }) });
    const [r] = await runReminders({ store, send: async () => {}, uids: ['u1'], now: NOW });
    expect(r).toMatchObject({ send: false, reason: 'nothing-due' });
  });
});

describe('/api/push-test', () => {
  const env = { FIREBASE_PROJECT_ID: 'p', ALLOWED_UIDS: 'u1' };
  const verifyToken = async (/** @type {string} */ token) => {
    if (token === 'good') return 'u1';
    if (token === 'stranger') return 'u9';
    throw new Error('bad token');
  };
  /** @param {string | null} token */
  const post = (token) =>
    new Request('http://x/api/push-test', {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it('sends a test only to the signed-in, allowed account', async () => {
    /** @type {string[]} */
    const titles = [];
    const handler = createPushTestHandler({
      env,
      verifyToken,
      store: fakeStore({ u1: pushDoc() }),
      send: async (_sub, payload) => {
        titles.push(JSON.parse(payload).title);
      },
      now: () => NOW,
    });
    expect((await handler(post(null))).status).toBe(401);
    expect((await handler(post('forged'))).status).toBe(401);
    expect((await handler(post('stranger'))).status).toBe(403);
    const res = await handler(post('good'));
    expect(await res.json()).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(titles).toEqual(['Test: Hashi: czas na naukę', 'Test: Hashi: czas na naukę']);
  });

  it('reports missing server configuration', async () => {
    const handler = createPushTestHandler({ env, verifyToken });
    expect(await (await handler(post('good'))).json()).toEqual({ error: 'not_configured' });
  });
});

describe('Firestore REST', () => {
  it('converts values both ways', () => {
    const doc = { a: 'x', n: 3, f: 1.5, b: true, z: null, list: [1, 'y'], map: { k: { d: 2 } } };
    expect(decodeFields(/** @type {any} */ (encodeValue(doc)).mapValue.fields)).toEqual(doc);
  });

  it('quotes field path segments that are not identifiers', () => {
    expect(fieldPath(['subscriptions', '3fa9'])).toBe('subscriptions.`3fa9`');
    expect(fieldPath(['lastSent'])).toBe('lastSent');
  });

  it('updates only the masked fields of an existing document', async () => {
    /** @type {any[]} */
    const requests = [];
    const db = firestoreRest({
      projectId: 'p',
      getToken: async () => 'tok',
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), init });
        return new Response('{}');
      },
    });
    await db.update('users/u1/meta/push', [['subscriptions', '3fa9']], {});
    const url = new URL(requests[0].url);
    expect(url.pathname).toBe('/v1/projects/p/databases/(default)/documents/users/u1/meta/push');
    expect(url.searchParams.getAll('updateMask.fieldPaths')).toEqual(['subscriptions.`3fa9`']);
    expect(url.searchParams.get('currentDocument.exists')).toBe('true');
    expect(requests[0].init.method).toBe('PATCH');
    expect(requests[0].init.headers.authorization).toBe('Bearer tok');
  });

  it('gets a service account token with a signed JWT and caches it', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    // the Netlify UI keeps the key with literal \n
    const pem = (await exportPKCS8(privateKey)).replace(/\n/g, '\\n');
    /** @type {string[]} */
    const assertions = [];
    const getToken = serviceAccountToken({
      clientEmail: 'sa@p.iam.gserviceaccount.com',
      privateKey: pem,
      now: () => NOW,
      fetchImpl: async (_url, init) => {
        assertions.push(new URLSearchParams(String(init?.body)).get('assertion') ?? '');
        return Response.json({ access_token: 'tok', expires_in: 3600 });
      },
    });
    expect(await getToken()).toBe('tok');
    expect(await getToken()).toBe('tok');
    expect(assertions).toHaveLength(1);
    const { payload } = await jwtVerify(assertions[0], publicKey, {
      issuer: 'sa@p.iam.gserviceaccount.com',
      audience: 'https://oauth2.googleapis.com/token',
      currentDate: new Date(NOW),
    });
    expect(payload.scope).toBe('https://www.googleapis.com/auth/datastore');
  });
});
