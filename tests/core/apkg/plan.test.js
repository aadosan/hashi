import { dayNumber, dayStart } from '../../../src/core/sched/day.js';
import { describe, expect, it } from 'vitest';
import { readPackage } from '../../../src/core/apkg/read.js';
import { planImport, stepsToStrings } from '../../../src/core/apkg/plan.js';
import { memoryStateFromSm2 } from '../../../src/core/apkg/convert-card.js';
import { replayRevlog } from '../../../src/core/sched/replay.js';
import { createIdGenerator } from '../../../src/core/model/ids.js';
import { defaultDeckConfig } from '../../../src/core/model/defaults.js';
import { stockNoteType } from '../../../src/core/model/builtin-notetypes.js';
import { buildPackage, sampleSpec, getSql } from '../../helpers/apkg-builder.js';

const NOW = 1_765_000_000_000; // Dec 2025

function emptyCollection() {
  return {
    decks: [{ id: 1, name: 'Default', configId: 1, updatedAt: 0 }],
    deckConfigs: [defaultDeckConfig(0)],
    noteTypes: [stockNoteType(1, 10, 0), stockNoteType(5, 11, 0)],
    notes: [],
    cards: [],
  };
}

/** Apply a plan's puts to an in-memory collection. */
function apply(col, plan) {
  const merge = (list, puts) => {
    const map = new Map(list.map((x) => [x.id, x]));
    for (const p of puts) map.set(p.id, p);
    return [...map.values()];
  };
  return {
    decks: merge(col.decks, plan.puts.decks),
    deckConfigs: merge(col.deckConfigs, plan.puts.deckConfigs),
    noteTypes: merge(col.noteTypes, plan.puts.noteTypes),
    notes: merge(col.notes, plan.puts.notes),
    cards: merge(col.cards, plan.puts.cards),
  };
}

async function pkgOf(spec = sampleSpec(), version = 3) {
  return readPackage(await buildPackage(spec, /** @type {1|2|3} */ (version)), {
    SQL: await getSql(),
  });
}

const ctx = () => ({ nowReal: NOW, periods: [], nextId: createIdGenerator(NOW) });
const opts = { updatePolicy: /** @type {const} */ ('ifNewer'), importScheduling: true };

describe('planImport: first import', () => {
  it('adds everything with Anki ids and maps decks and presets', async () => {
    const plan = planImport(await pkgOf(), emptyCollection(), opts, ctx());
    const s = plan.summary;
    expect(s.notes).toEqual({ added: 4, updated: 0, skipped: 0 });
    expect(s.cards).toEqual({ added: 5, updated: 0, skipped: 0 });
    expect(s.noteTypes.added).toBe(2);
    expect(s.decks).toEqual({ added: 2, updated: 0, skipped: 1 }); // Lang, Lang::JP; Default matched by name
    // empty collection: preset 1 takes the package's values, 3001 is new
    expect(s.deckConfigs).toEqual({ added: 1, updated: 1, skipped: 0 });
    expect(s.unsupported[0]).toMatch(/filtered deck/);
    expect(s.media).toBe(2);
    expect(plan.puts.notes.map((n) => n.id).sort()).toEqual([5001, 5002, 5003, 5004]);
    const jp = plan.puts.decks.find((d) => d.name === 'Lang::JP');
    expect(jp?.id).toBe(2002);
  });

  it('derives scheduling from revlog, FSRS data and SM-2', async () => {
    const plan = planImport(await pkgOf(), emptyCollection(), opts, ctx());
    expect(plan.summary.scheduling).toEqual({ replay: 1, fsrs: 1, sm2: 1, new: 2 });
    const byId = new Map(plan.puts.cards.map((c) => [c.id, c]));

    const fresh = byId.get(6001);
    expect(fresh).toMatchObject({ state: 0, position: 7, deckId: 2002 });

    const replayed = /** @type {any} */ (byId.get(6002));
    expect(replayed.state).toBe(2);
    expect(replayed.lapses).toBe(1);
    expect(replayed.revlog).toHaveLength(4);
    // states before each answer: learning, graduated after the 10m step, a lapse
    // into relearning
    expect(replayed.revlog.map((e) => e.state)).toEqual([0, 1, 2, 3]);
    expect(replayed.revlog.every((e) => e.stability > 0 && e.difficulty > 0)).toBe(true);
    // the revlog stays the source of truth: replay reproduces the stored state
    const deckConfig = /** @type {any} */ (plan.puts.deckConfigs.find((c) => c.id === 3001));
    expect(replayRevlog(replayed, deckConfig, [])).toMatchObject({
      due: replayed.due,
      stability: replayed.stability,
      difficulty: replayed.difficulty,
    });

    const fsrs = /** @type {any} */ (byId.get(6003));
    expect(fsrs).toMatchObject({
      state: 2,
      stability: 31.5,
      difficulty: 4.2,
      suspended: true,
      lastReview: 1_760_000_000_000,
    });
    expect(JSON.parse(fsrs.ankiData).cd).toBe('{"x":1}'); // unknown keys preserved

    const filtered = /** @type {any} */ (byId.get(6004));
    expect(filtered.deckId).toBe(2001); // home deck
    // odue: days since crt, starting at the rollover of that calendar day
    expect(filtered.due).toBe(dayStart(dayNumber(1_700_000_000_000) + 690));
    expect(filtered.state).toBe(2);
  });

  it('converts SM-2 like fsrs-rs: stability ~ interval at 90% retention', () => {
    const m = memoryStateFromSm2(2.5, 10, 0.9);
    expect(m.stability).toBeCloseTo(10, 4);
    expect(m.difficulty).toBeGreaterThanOrEqual(1);
    expect(m.difficulty).toBeLessThanOrEqual(10);
    // a lower ease means a harder card
    expect(memoryStateFromSm2(1.3, 10).difficulty).toBeGreaterThan(m.difficulty);
  });

  it('keeps existing presets once the collection has notes', async () => {
    const pkg = await pkgOf();
    const col = apply(emptyCollection(), planImport(pkg, emptyCollection(), opts, ctx()));
    col.deckConfigs = col.deckConfigs.map((c) => (c.id === 1 ? { ...c, newPerDay: 3 } : c));
    const again = planImport(pkg, col, opts, ctx());
    expect(again.summary.deckConfigs).toEqual({ added: 0, updated: 0, skipped: 2 });
    expect(again.puts.deckConfigs).toEqual([]);
  });

  it('creates presets that are new and converts steps', async () => {
    const plan = planImport(await pkgOf(), { ...emptyCollection(), deckConfigs: [] }, opts, ctx());
    const preset = plan.puts.deckConfigs.find((c) => c.id === 3001);
    expect(preset).toMatchObject({
      newPerDay: 15,
      learningSteps: ['1m', '10m'],
      relearningSteps: ['10m'],
    });
    expect(preset?.desiredRetention).toBeCloseTo(0.88, 5);
    expect(stepsToStrings([0.5, 90, 120, 2880])).toEqual(['1m', '90m', '2h', '2d']);
  });

  it('works the same for Legacy 1 and Legacy 2', async () => {
    for (const v of [1, 2]) {
      const plan = planImport(await pkgOf(sampleSpec(), v), emptyCollection(), opts, ctx());
      expect(plan.summary.notes.added).toBe(4);
      expect(plan.summary.scheduling).toEqual({ replay: 1, fsrs: 1, sm2: 1, new: 2 });
    }
  });
});

describe('planImport: options', () => {
  it('without scheduling: cards are new, no revlog, leech and marked removed', async () => {
    const plan = planImport(
      await pkgOf(),
      emptyCollection(),
      { ...opts, importScheduling: false },
      ctx(),
    );
    expect(
      plan.puts.cards.every((c) => c.state === 0 && c.revlog.length === 0 && !c.suspended),
    ).toBe(true);
    expect(plan.puts.notes.find((n) => n.id === 5002)?.tags).toEqual(['vocab']);
    expect(plan.puts.notes.find((n) => n.id === 5003)?.tags).toEqual([]);
  });

  it('re-import skips everything', async () => {
    const pkg = await pkgOf();
    const col = apply(emptyCollection(), planImport(pkg, emptyCollection(), opts, ctx()));
    const again = planImport(pkg, col, opts, ctx()).summary;
    expect(again.notes).toEqual({ added: 0, updated: 0, skipped: 4 });
    expect(again.cards).toEqual({ added: 0, updated: 0, skipped: 5 });
    expect(again.noteTypes.added).toBe(0);
    expect(again.decks.added).toBe(0);
  });

  it('updates notes per policy: if newer / always / never', async () => {
    const col = apply(emptyCollection(), planImport(await pkgOf(), emptyCollection(), opts, ctx()));
    const spec = sampleSpec();
    spec.notes[1] = { ...spec.notes[1], mod: 999, fields: ['neko!', 'cat!'] };
    spec.notes[2] = { ...spec.notes[2], mod: 100, fields: ['older', 'older'] };
    const pkg = await pkgOf(spec);
    const ifNewer = planImport(pkg, col, opts, ctx());
    expect(ifNewer.summary.notes).toEqual({ added: 0, updated: 1, skipped: 3 });
    expect(ifNewer.puts.notes[0].fields).toEqual(['neko!', 'cat!']);
    expect(
      planImport(pkg, col, { ...opts, updatePolicy: 'always' }, ctx()).summary.notes.updated,
    ).toBe(4);
    expect(
      planImport(pkg, col, { ...opts, updatePolicy: 'never' }, ctx()).summary.notes.updated,
    ).toBe(0);
  });

  it('keeps existing scheduling unless the policy is "always"', async () => {
    const pkg = await pkgOf();
    const col = apply(emptyCollection(), planImport(pkg, emptyCollection(), opts, ctx()));
    // simulate local progress on card 6001
    col.cards = col.cards.map((c) => (c.id === 6001 ? { ...c, state: 2, reps: 9 } : c));
    expect(planImport(pkg, col, opts, ctx()).puts.cards).toHaveLength(0);
    const always = planImport(pkg, col, { ...opts, updatePolicy: 'always' }, ctx());
    expect(always.summary.cards.updated).toBe(5);
    expect(always.puts.cards.find((c) => c.id === 6001)?.state).toBe(0);
  });

  it('imports a note type with a different structure as a copy, and reuses it next time', async () => {
    const spec = sampleSpec();
    const col0 = apply(
      emptyCollection(),
      planImport(await pkgOf(spec), emptyCollection(), opts, ctx()),
    );
    const changed = sampleSpec();
    changed.noteTypes[0] = { ...changed.noteTypes[0], fields: ['Front', 'Back', 'Extra'] };
    changed.notes = changed.notes.map((n) =>
      n.mid === 1001
        ? { ...n, guid: `${n.guid}-2`, id: n.id + 100, fields: [...n.fields, 'x'] }
        : n,
    );
    changed.cards = changed.cards.map((c) =>
      c.nid < 5004 ? { ...c, id: c.id + 100, nid: c.nid + 100 } : c,
    );
    const pkg = await pkgOf(changed);
    const plan = planImport(pkg, col0, opts, ctx());
    expect(plan.summary.noteTypeCopies).toEqual(['Basic (imported)']);
    const copy = plan.puts.noteTypes.find((n) => n.name === 'Basic (imported)');
    expect(plan.puts.notes.filter((n) => n.noteTypeId === copy?.id)).toHaveLength(3);
    const col1 = apply(col0, plan);
    expect(planImport(pkg, col1, opts, ctx()).summary.noteTypeCopies).toEqual([]);
  });

  it('updates templates of an identical note type when newer', async () => {
    const col = apply(emptyCollection(), planImport(await pkgOf(), emptyCollection(), opts, ctx()));
    const spec = sampleSpec();
    spec.noteTypes[0] = { ...spec.noteTypes[0], mtime: 500, css: '.card { color: red }' };
    const plan = planImport(await pkgOf(spec), col, opts, ctx());
    expect(plan.summary.noteTypes.updated).toBe(1);
    expect(plan.puts.noteTypes[0].css).toBe('.card { color: red }');
  });
});

describe('deck language and Add with AI role in packages', () => {
  const spec = () => {
    const s = sampleSpec();
    s.decks = s.decks.map((d) =>
      d.id === 2001 ? { ...d, extra: { pwaLanguage: 'pl', pwaAiRole: 'all', other: 1 } } : d,
    );
    return s;
  };

  it.each([2, 3])(
    'reads them in format %i and fills in what a local deck lacks',
    async (version) => {
      const pkg = await pkgOf(spec(), version);
      expect(pkg.decks.find((d) => d.id === 2001)).toMatchObject({ language: 'pl', aiRole: 'all' });
      const fresh = planImport(pkg, emptyCollection(), opts, ctx());
      expect(fresh.puts.decks.find((d) => d.name === 'Lang')).toMatchObject({
        language: 'pl',
        aiRole: 'all',
      });
      const col = emptyCollection();
      col.decks.push({ id: 77, name: 'Lang', configId: 1, updatedAt: 0 });
      const again = planImport(pkg, col, opts, ctx());
      expect(again.puts.decks.find((d) => d.id === 77)).toMatchObject({
        language: 'pl',
        aiRole: 'all',
      });
      expect(again.summary.decks.updated).toBe(1);
    },
  );
});
