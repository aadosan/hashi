/**
 * Anki-style ids and guids.
 * Ids are millisecond timestamps, bumped to stay unique (Anki does the same).
 * Guids use Anki's base91 alphabet (pylib/anki/utils.py base91 / guid64).
 */

const BASE91 =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~';

/**
 * Create an id generator. `last` lets callers seed it with the largest id in use.
 * @param {number} [last]
 */
export function createIdGenerator(last = 0) {
  /** @param {number} nowReal */
  return function nextId(nowReal) {
    last = Math.max(nowReal, last + 1);
    return last;
  };
}

/**
 * 64-bit random guid in base91, like Anki's guid64().
 * @param {() => number} [random] returns [0, 1); injectable for tests
 */
export function newGuid(random = Math.random) {
  // 64 random bits as BigInt
  let n = 0n;
  for (let i = 0; i < 4; i++) n = (n << 16n) | BigInt(Math.floor(random() * 65536));
  let out = '';
  do {
    out = BASE91[Number(n % 91n)] + out;
    n /= 91n;
  } while (n > 0n);
  return out;
}
