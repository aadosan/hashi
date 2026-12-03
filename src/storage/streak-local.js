/**
 * Cleared study days of the streak on this device only (local-only mode, no
 * account). Same interface as storage/firestore/streak-doc.js.
 *
 * @typedef {object} StreakStore
 * @property {() => Promise<number[]>} read          day numbers, ascending
 * @property {(days: number[]) => Promise<void>} add  union with the stored days
 */

const KEY = 'streak.days';

/** @param {unknown} list @returns {number[]} */
export const cleanDays = (list) =>
  Array.isArray(list)
    ? [...new Set(list.filter((d) => Number.isInteger(d)))].sort((a, b) => a - b)
    : [];

/** @returns {{get: (k: string) => string | null, set: (k: string, v: string) => void}} */
function browserKv() {
  return {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        // storage full or blocked: the streak is lost on this device only
      }
    },
  };
}

/**
 * @param {{get: (k: string) => string | null, set: (k: string, v: string) => void}} [kv]
 * @returns {StreakStore}
 */
export function createLocalStreakStore(kv = browserKv()) {
  const read = async () => {
    try {
      return cleanDays(JSON.parse(kv.get(KEY) ?? '[]'));
    } catch {
      return [];
    }
  };
  return {
    read,
    async add(days) {
      kv.set(KEY, JSON.stringify(cleanDays([...(await read()), ...days])));
    },
  };
}
