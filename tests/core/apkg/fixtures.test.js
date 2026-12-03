/**
 * Verification against real exports from current Anki (SPEC §7, §16).
 * Put the same deck exported twice into /fixtures (gitignored):
 *   fixtures/latest.apkg   default export (Latest format)
 *   fixtures/legacy2.apkg  export with "Support older Anki versions"
 * Tests are skipped when the files are missing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readPackage } from '../../../src/core/apkg/read.js';
import { planImport } from '../../../src/core/apkg/plan.js';
import { replayRevlog } from '../../../src/core/sched/replay.js';
import { createIdGenerator } from '../../../src/core/model/ids.js';
import { defaultDeckConfig } from '../../../src/core/model/defaults.js';
import { getSql } from '../../helpers/apkg-builder.js';

const LATEST = 'fixtures/latest.apkg';
const LEGACY2 = existsSync('fixtures/legacy2.apkg')
  ? 'fixtures/legacy2.apkg'
  : 'fixtures/legacy.apkg';
const have = existsSync(LATEST) && existsSync(LEGACY2);

/** @param {string} path */
const load = async (path) =>
  readPackage(new Uint8Array(readFileSync(path)), { SQL: await getSql() });

// parsing two real decks with thousands of revlog entries takes a few seconds
describe.skipIf(!have)('real Anki exports', { timeout: 30_000 }, () => {
  it('both formats describe the same notes, cards, note types and revlog', async () => {
    const [a, b] = await Promise.all([load(LATEST), load(LEGACY2)]);
    expect(a.version).toBe(3);
    expect(b.version).toBe(2);
    const notes = (/** @type {typeof a} */ p) =>
      p.notes.map((n) => [n.guid, n.fields, n.tags]).sort();
    expect(notes(a)).toEqual(notes(b));
    expect(a.cards.map((c) => c.id).sort()).toEqual(b.cards.map((c) => c.id).sort());
    expect(a.revlog.length).toBe(b.revlog.length);
    const nts = (/** @type {typeof a} */ p) =>
      p.noteTypes.map((n) => [n.id, n.kind, n.fields.map((f) => f.name), n.templates]).sort();
    expect(nts(a)).toEqual(nts(b));
    expect(a.media.map((m) => m.name).sort()).toEqual(b.media.map((m) => m.name).sort());
  });

  it('imports into an empty collection and replay reproduces every card state', async () => {
    const pkg = await load(LATEST);
    const plan = planImport(
      pkg,
      {
        decks: [{ id: 1, name: 'Default', configId: 1, updatedAt: 0 }],
        deckConfigs: [defaultDeckConfig(0)],
        noteTypes: [],
        notes: [],
        cards: [],
      },
      { updatePolicy: 'ifNewer', importScheduling: true },
      { nowReal: Date.now(), periods: [], nextId: createIdGenerator(Date.now()) },
    );
    expect(plan.summary.notes.added).toBe(pkg.notes.length);
    expect(plan.summary.cards.added + plan.summary.cards.skipped).toBe(pkg.cards.length);
    // the imported presets win over the default (Anki's default preset has id 1 too)
    const configs = new Map([defaultDeckConfig(0), ...plan.puts.deckConfigs].map((c) => [c.id, c]));
    const decks = new Map(plan.puts.decks.map((d) => [d.id, d]));
    for (const card of plan.puts.cards.filter((c) => c.revlog.some((e) => e.rating > 0))) {
      const cfg = configs.get(decks.get(card.deckId)?.configId ?? 1) ?? defaultDeckConfig(0);
      const replayed = replayRevlog(card, cfg, []);
      expect(replayed.state).toBe(card.state);
      if (card.state !== 0) expect(replayed.due).toBe(card.due);
    }
  });
});
