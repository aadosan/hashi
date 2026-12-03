// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchForUpdates } from '../../src/app/update-check.js';

/** @param {any} body */
const deployed = (body) => vi.fn(async () => ({ ok: true, json: async () => body }));

afterEach(() => vi.unstubAllGlobals());

describe('watchForUpdates', () => {
  it('reports a deployed build with another commit, once', async () => {
    const fetch = deployed({ commit: 'bbbbbbb', dataVersion: 2 });
    vi.stubGlobal('fetch', fetch);
    /** @type {any[]} */
    const seen = [];
    watchForUpdates({ commit: 'aaaaaaa', dataVersion: 1 }, (d) => seen.push(d));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ commit: 'bbbbbbb', dataVersion: 2 });
    expect(fetch).toHaveBeenCalledWith('/version.json', { cache: 'no-store' });
  });

  it('stays quiet on the same build or without version.json', async () => {
    const onNewer = vi.fn();
    vi.stubGlobal('fetch', deployed({ commit: 'aaaaaaa', dataVersion: 1 }));
    watchForUpdates({ commit: 'aaaaaaa', dataVersion: 1 }, onNewer);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false })),
    );
    watchForUpdates({ commit: 'aaaaaaa', dataVersion: 1 }, onNewer);
    await new Promise((r) => setTimeout(r, 10));
    expect(onNewer).not.toHaveBeenCalled();
  });
});
