import { describe, expect, it } from 'vitest';
import { createLocalStreakStore } from '../../src/storage/streak-local.js';

function memoryKv() {
  /** @type {Map<string, string>} */
  const m = new Map();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), m };
}

describe('local streak store', () => {
  it('read of nothing is []', async () => {
    expect(await createLocalStreakStore(memoryKv()).read()).toEqual([]);
  });

  it('add merges with days already stored', async () => {
    const store = createLocalStreakStore(memoryKv());
    await store.add([2, 1]);
    await store.add([3, 2]);
    expect(await store.read()).toEqual([1, 2, 3]);
  });

  it('ignores non-integers in stored data', async () => {
    const kv = memoryKv();
    kv.set('streak.days', JSON.stringify([1, 'x', 2.5, 4]));
    expect(await createLocalStreakStore(kv).read()).toEqual([1, 4]);
    kv.set('streak.days', '{bad');
    expect(await createLocalStreakStore(kv).read()).toEqual([]);
  });
});
