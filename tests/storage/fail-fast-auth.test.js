import { afterEach, describe, expect, it } from 'vitest';
import { failFastAuthRequests } from '../../src/storage/firestore/firebase.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A fetch that never answers unless aborted (iOS airplane mode in the installed app). */
const hangingFetch = /** @type {typeof fetch} */ (
  (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    })
);

describe('failFastAuthRequests', () => {
  it('aborts hanging Auth requests during startup, then restores fetch', async () => {
    globalThis.fetch = hangingFetch;
    const restore = failFastAuthRequests(20);
    await expect(
      fetch('https://securetoken.googleapis.com/v1/token?key=x', { method: 'POST' }),
    ).rejects.toThrow('aborted');
    restore();
    expect(globalThis.fetch).toBe(hangingFetch);
  });

  it('leaves other requests alone', async () => {
    let seen = /** @type {AbortSignal | undefined | null} */ (null);
    globalThis.fetch = /** @type {typeof fetch} */ (
      async (_input, init) => {
        seen = init?.signal;
        return new Response('ok');
      }
    );
    const restore = failFastAuthRequests(20);
    await fetch('https://firestore.googleapis.com/x');
    expect(seen).toBeUndefined();
    restore();
  });
});
