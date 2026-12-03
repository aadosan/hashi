/**
 * Minimal Firestore REST client for Netlify Functions, with a service account
 * and no Admin SDK: an OAuth access token from a JWT signed with jose
 * (https://developers.google.com/identity/protocols/oauth2/service-account#httprest),
 * then documents.get / documents.patch
 * (https://firebase.google.com/docs/firestore/reference/rest).
 *
 * The service account bypasses firestore.rules, so its key stays in the
 * Netlify environment only.
 */
import { SignJWT, importPKCS8 } from 'jose';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/datastore';

/**
 * Access token getter, cached until shortly before it expires.
 * @param {{clientEmail: string, privateKey: string, fetchImpl?: typeof fetch, now?: () => number}} o
 * @returns {() => Promise<string>}
 */
export function serviceAccountToken(o) {
  const fetchImpl = o.fetchImpl ?? ((...a) => fetch(...a));
  const now = o.now ?? (() => Date.now());
  /** @type {{token: string, expires: number} | null} */
  let cached = null;
  return async () => {
    if (cached && cached.expires > now() + 60_000) return cached.token;
    // the Netlify UI stores the key with literal \n
    const key = await importPKCS8(o.privateKey.replace(/\\n/g, '\n'), 'RS256');
    const iat = Math.floor(now() / 1000);
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(o.clientEmail)
      .setAudience(TOKEN_URL)
      .setIssuedAt(iat)
      .setExpirationTime(iat + 3600)
      .sign(key);
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    if (!res.ok) throw new Error(`token ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    cached = { token: data.access_token, expires: now() + data.expires_in * 1000 };
    return cached.token;
  };
}

/**
 * Firestore Value -> plain JS.
 * @param {any} v
 * @returns {any}
 */
export function decodeValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) return decodeFields(v.mapValue.fields ?? {});
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(decodeValue);
  return null;
}

/** @param {Record<string, any>} fields */
export function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeValue(v)]));
}

/**
 * Plain JS -> Firestore Value (strings, numbers, booleans, null, arrays, objects).
 * @param {any} x
 * @returns {any}
 */
export function encodeValue(x) {
  if (x === null || x === undefined) return { nullValue: null };
  if (typeof x === 'string') return { stringValue: x };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number')
    return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(encodeValue) } };
  return {
    mapValue: {
      fields: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, encodeValue(v)])),
    },
  };
}

/**
 * A field path for updateMask; segments that are not plain identifiers are
 * quoted with backticks (ids like "3fa9…" start with a digit).
 * @param {string[]} segments
 */
export function fieldPath(segments) {
  return segments
    .map((s) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : '`' + s.replace(/[`\\]/g, '\\$&') + '`'))
    .join('.');
}

/**
 * @param {{projectId: string, getToken: () => Promise<string>, fetchImpl?: typeof fetch}} o
 */
export function firestoreRest(o) {
  const fetchImpl = o.fetchImpl ?? ((...a) => fetch(...a));
  const base = `https://firestore.googleapis.com/v1/projects/${o.projectId}/databases/(default)/documents`;

  /** @param {string} path @param {RequestInit} init */
  async function call(path, init) {
    const res = await fetchImpl(`${base}/${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${await o.getToken()}`,
        'content-type': 'application/json',
      },
    });
    return res;
  }

  return {
    /**
     * @param {string} path  e.g. "users/abc/meta/push"
     * @returns {Promise<Record<string, any> | null>}
     */
    async get(path) {
      const res = await call(path, { method: 'GET' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`get ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return decodeFields((await res.json()).fields ?? {});
    },

    /**
     * Update only the masked fields of an existing document. A masked field
     * missing from `values` is deleted.
     * @param {string} path
     * @param {string[][]} mask   field paths as segments
     * @param {Record<string, any>} values  top-level fields to write
     */
    async update(path, mask, values) {
      const q = new URLSearchParams();
      for (const m of mask) q.append('updateMask.fieldPaths', fieldPath(m));
      q.append('currentDocument.exists', 'true');
      const res = await call(`${path}?${q}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fields: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, encodeValue(v)])),
        }),
      });
      if (!res.ok) throw new Error(`update ${res.status}: ${(await res.text()).slice(0, 200)}`);
    },
  };
}
