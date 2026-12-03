/**
 * Import planning (SPEC §7.2). Pure: given the parsed package and the current
 * collection, decide what to add, update or skip, and build the documents.
 *
 * - Decks are matched by name (case-insensitive), like Anki's importer
 *   (rslib/src/import_export/package/apkg/import/decks.rs). Filtered decks are not
 *   imported; their cards go back to their home deck (odid).
 * - Deck presets are added when their id is unknown; existing presets are not changed.
 * - Note types are matched by id. Structurally identical ones (kind, field names,
 *   template names) get templates/CSS updated per the update policy; different ones
 *   are imported as a copy (re-imports reuse that copy).
 * - Notes are matched by guid; the update policy compares note mtime ("if newer").
 * - Cards are matched by id; existing scheduling is kept unless the policy is "always".
 */
import { convertCard } from './convert-card.js';
import { waitFromData } from './custom-data.js';
import { normalizeDeckName } from '../model/decks.js';

/** @typedef {import('./read.js').AnkiPackage} AnkiPackage */
/** @typedef {import('./read.js').AnkiNoteType} AnkiNoteType */
/** @typedef {import('../model/types.js').Deck} Deck */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../model/types.js').NoteType} NoteType */
/** @typedef {import('../model/types.js').Note} Note */
/** @typedef {import('../model/types.js').Card} Card */

/**
 * @typedef {object} ImportOptions
 * @property {'ifNewer' | 'always' | 'never'} updatePolicy
 * @property {boolean} importScheduling
 */

/**
 * @typedef {{added: number, updated: number, skipped: number}} Counts
 * @typedef {object} ImportSummary
 * @property {Counts} notes
 * @property {Counts} cards
 * @property {Counts} noteTypes
 * @property {Counts} decks
 * @property {Counts} deckConfigs
 * @property {Record<'replay' | 'fsrs' | 'sm2' | 'new', number>} scheduling  how card states were derived
 * @property {string[]} noteTypeCopies
 * @property {string[]} unsupported
 * @property {number} media
 */

/**
 * @typedef {object} ImportPlan
 * @property {{decks: Deck[], deckConfigs: DeckConfig[], noteTypes: NoteType[], notes: Note[], cards: Card[]}} puts
 * @property {{noteTypes: number[]}} deletes   unused local note types replaced by imported ones
 * @property {ImportSummary} summary
 */

const counts = () => ({ added: 0, updated: 0, skipped: 0 });

/**
 * Anki stores steps in minutes; ts-fsrs takes "1m" / "2h" / "3d".
 * @param {number[]} minutes
 */
export function stepsToStrings(minutes) {
  return minutes
    .filter((m) => m > 0)
    .map((m) => {
      if (m >= 1440 && m % 1440 === 0) return `${m / 1440}d`;
      if (m >= 60 && m % 60 === 0) return `${m / 60}h`;
      return `${Math.max(1, Math.round(m))}m`;
    });
}

/**
 * Structure key: kind, field names and template names in order.
 * @param {{kind: string, fields: {name: string}[], templates: {name: string}[]}} nt
 */
export function structureKey(nt) {
  return JSON.stringify([nt.kind, nt.fields.map((f) => f.name), nt.templates.map((t) => t.name)]);
}

/**
 * @param {AnkiPackage} pkg
 * @param {{decks: Deck[], deckConfigs: DeckConfig[], noteTypes: NoteType[], notes: Note[], cards: Card[]}} existing
 * @param {ImportOptions} options
 * @param {{nowReal: number, periods: import('../sched/clock.js').FreezePeriod[], nextId: (t: number) => number}} ctx
 * @returns {ImportPlan}
 */
export function planImport(pkg, existing, options, ctx) {
  const t = ctx.nowReal;
  const ids = {
    decks: new Set(existing.decks.map((d) => d.id)),
    deckConfigs: new Set(existing.deckConfigs.map((c) => c.id)),
    noteTypes: new Set(existing.noteTypes.map((n) => n.id)),
    notes: new Set(existing.notes.map((n) => n.id)),
    cards: new Map(existing.cards.map((c) => [c.id, c])),
  };
  /** Keep the Anki id when it is free, else allocate a new one. @param {Set<number> | Map<number, any>} used @param {number} id */
  const claim = (used, id) => {
    const out = used.has(id) ? ctx.nextId(t) : id;
    if (used instanceof Set) used.add(out);
    return out;
  };

  /** @type {ImportPlan} */
  const plan = {
    puts: { decks: [], deckConfigs: [], noteTypes: [], notes: [], cards: [] },
    deletes: { noteTypes: [] },
    summary: {
      notes: counts(),
      cards: counts(),
      noteTypes: counts(),
      decks: counts(),
      deckConfigs: counts(),
      scheduling: { replay: 0, fsrs: 0, sm2: 0, new: 0 },
      noteTypeCopies: [],
      unsupported: [],
      media: pkg.media.length,
    },
  };
  const s = plan.summary;

  // ---------- deck presets ----------
  /** @type {Map<number, DeckConfig>} incoming config id -> local config */
  const configMap = new Map();
  const localConfigs = new Map(existing.deckConfigs.map((c) => [c.id, c]));
  // First import into an empty collection: presets from the package replace the
  // local defaults with the same id, so the user's Anki settings carry over.
  const firstImport = existing.notes.length === 0;
  for (const ac of pkg.deckConfigs) {
    const local = localConfigs.get(ac.id);
    if (local && !firstImport) {
      configMap.set(ac.id, local);
      s.deckConfigs.skipped++;
      continue;
    }
    /** @type {DeckConfig} */
    const cfg = {
      id: local ? local.id : claim(ids.deckConfigs, ac.id),
      name: ac.name,
      desiredRetention: Math.min(0.99, Math.max(0.7, ac.desiredRetention || 0.9)),
      newPerDay: ac.newPerDay,
      reviewsPerDay: ac.reviewsPerDay,
      learningSteps: stepsToStrings(ac.learnSteps),
      relearningSteps: stepsToStrings(ac.relearnSteps),
      maximumInterval: ac.maximumInterval || 36500,
      buryNew: ac.buryNew,
      buryReviews: ac.buryReviews,
      leechThreshold: ac.leechThreshold || 8,
      ...(ac.easyDays?.length === 7 ? { easyDays: ac.easyDays } : {}),
      ...(ac.fsrsParams?.length === 21 ? { fsrsParams: ac.fsrsParams } : {}),
      updatedAt: t,
    };
    configMap.set(ac.id, cfg);
    plan.puts.deckConfigs.push(cfg);
    if (local) s.deckConfigs.updated++;
    else s.deckConfigs.added++;
  }
  const defaultConfig = /** @type {DeckConfig} */ (
    configMap.get(1) ?? localConfigs.get(1) ?? existing.deckConfigs[0] ?? plan.puts.deckConfigs[0]
  );

  // ---------- decks ----------
  /** @type {Map<number, Deck>} incoming deck id -> local deck */
  const deckMap = new Map();
  const byName = new Map(existing.decks.map((d) => [d.name.toLowerCase(), d]));
  const filtered = pkg.decks.filter((d) => d.filtered);
  if (filtered.length)
    s.unsupported.push(
      `${filtered.length} filtered deck(s): cards were returned to their home decks`,
    );
  // parents first so subdecks find them
  for (const ad of pkg.decks
    .filter((d) => !d.filtered)
    .sort((a, b) => a.name.split('::').length - b.name.split('::').length)) {
    const name = normalizeDeckName(ad.name) || 'Default';
    const local = byName.get(name.toLowerCase());
    if (local) {
      deckMap.set(ad.id, local);
      // the package's language and Add with AI role fill in what the local deck lacks
      const extra = {
        ...(ad.language && !local.language ? { language: ad.language } : {}),
        ...(ad.aiRole && !local.aiRole ? { aiRole: ad.aiRole } : {}),
      };
      if (Object.keys(extra).length) {
        plan.puts.decks.push({ ...local, ...extra, updatedAt: t });
        s.decks.updated++;
      } else s.decks.skipped++;
      continue;
    }
    /** @type {Deck} */
    const deck = {
      id: claim(ids.decks, ad.id),
      name,
      configId: (configMap.get(ad.configId) ?? defaultConfig).id,
      ...(ad.language ? { language: ad.language } : {}),
      ...(ad.aiRole ? { aiRole: ad.aiRole } : {}),
      updatedAt: t,
    };
    byName.set(name.toLowerCase(), deck);
    deckMap.set(ad.id, deck);
    plan.puts.decks.push(deck);
    s.decks.added++;
  }
  // missing parents (packages normally include them)
  for (const d of [...plan.puts.decks]) {
    const parts = d.name.split('::');
    for (let i = 1; i < parts.length; i++) {
      const pn = parts.slice(0, i).join('::');
      if (byName.has(pn.toLowerCase())) continue;
      const parent = { id: ctx.nextId(t), name: pn, configId: d.configId, updatedAt: t };
      byName.set(pn.toLowerCase(), parent);
      plan.puts.decks.push(parent);
      s.decks.added++;
    }
  }
  const fallbackDeck = /** @type {Deck} */ (
    byName.get('default') ?? existing.decks[0] ?? plan.puts.decks[0]
  );
  const allDecks = new Map([...existing.decks, ...plan.puts.decks].map((d) => [d.id, d]));
  const allConfigs = new Map(
    [...existing.deckConfigs, ...plan.puts.deckConfigs].map((c) => [c.id, c]),
  );
  /** @param {number} deckId */
  const configOfDeck = (deckId) =>
    allConfigs.get(allDecks.get(deckId)?.configId ?? 1) ?? defaultConfig;

  // ---------- note types ----------
  /** @type {Map<number, NoteType>} incoming notetype id -> local notetype */
  const ntMap = new Map();
  const localNts = new Map(existing.noteTypes.map((n) => [n.id, n]));
  const ntNames = new Set(existing.noteTypes.map((n) => n.name.toLowerCase()));
  /** @param {string} name */
  const uniqueName = (name, /** @type {number} */ id) => {
    if (!ntNames.has(name.toLowerCase())) return name;
    let n = `${name}-${id.toString(36).slice(-4)}`;
    while (ntNames.has(n.toLowerCase())) n += '+';
    return n;
  };
  /** @param {AnkiNoteType} ant @param {number} id @param {string} name @returns {NoteType} */
  const toNoteType = (ant, id, name) => ({
    id,
    name,
    kind: ant.kind,
    fields: ant.fields.map((f) => ({
      name: f.name,
      sticky: f.sticky,
      rtl: f.rtl,
      font: f.font,
      size: f.size,
    })),
    templates: ant.templates.map((tp) => ({ name: tp.name, qfmt: tp.qfmt, afmt: tp.afmt })),
    css: ant.css,
    sortField: Math.min(ant.sortField, Math.max(0, ant.fields.length - 1)),
    stockKind: /** @type {NoteType['stockKind']} */ (
      ant.stockKind >= 0 && ant.stockKind <= 6 ? ant.stockKind : 0
    ),
    updatedAt: t,
    anki: { mtime: ant.mtime, originalId: ant.id },
  });

  const noteTypesInUse = new Set(existing.notes.map((n) => n.noteTypeId));
  for (const ant of pkg.noteTypes) {
    const local = localNts.get(ant.id);
    if (!local) {
      // a previous import may have created a copy of this note type
      const copy = existing.noteTypes.find(
        (n) => n.anki?.originalId === ant.id && structureKey(n) === structureKey(ant),
      );
      if (copy) {
        ntMap.set(ant.id, copy);
        s.noteTypes.skipped++;
        continue;
      }
      // An unused local note type with the same name and structure (e.g. a built-in
      // "Basic" in a fresh collection) is replaced, so no "Basic-xxxx" duplicate appears.
      const unused = existing.noteTypes.find(
        (n) =>
          n.name.toLowerCase() === ant.name.toLowerCase() &&
          structureKey(n) === structureKey(ant) &&
          !noteTypesInUse.has(n.id) &&
          !plan.deletes.noteTypes.includes(n.id),
      );
      if (unused) {
        plan.deletes.noteTypes.push(unused.id);
        ntNames.delete(unused.name.toLowerCase());
      }
      const nt = toNoteType(ant, claim(ids.noteTypes, ant.id), uniqueName(ant.name, ant.id));
      ntNames.add(nt.name.toLowerCase());
      ntMap.set(ant.id, nt);
      plan.puts.noteTypes.push(nt);
      s.noteTypes.added++;
      continue;
    }
    if (structureKey(local) === structureKey(ant)) {
      ntMap.set(ant.id, local);
      const localMtime = Number(local.anki?.mtime ?? 0);
      const update =
        options.updatePolicy === 'always' ||
        (options.updatePolicy === 'ifNewer' && ant.mtime > localMtime);
      if (update) {
        const updated = {
          ...local,
          templates: local.templates.map((tp, i) => ({
            ...tp,
            qfmt: ant.templates[i].qfmt,
            afmt: ant.templates[i].afmt,
          })),
          css: ant.css,
          updatedAt: t,
          anki: { ...(local.anki ?? {}), mtime: ant.mtime },
        };
        ntMap.set(ant.id, updated);
        plan.puts.noteTypes.push(updated);
        s.noteTypes.updated++;
      } else s.noteTypes.skipped++;
      continue;
    }
    // same id, different structure: import into a copy
    const existingCopy = existing.noteTypes.find(
      (n) =>
        n.id !== local.id && n.anki?.originalId === ant.id && structureKey(n) === structureKey(ant),
    );
    if (existingCopy) {
      ntMap.set(ant.id, existingCopy);
      s.noteTypes.skipped++;
      continue;
    }
    const copy = toNoteType(ant, ctx.nextId(t), uniqueName(`${ant.name} (imported)`, ant.id));
    ntNames.add(copy.name.toLowerCase());
    ntMap.set(ant.id, copy);
    plan.puts.noteTypes.push(copy);
    s.noteTypes.added++;
    s.noteTypeCopies.push(copy.name);
  }

  // ---------- notes ----------
  const notesByGuid = new Map(existing.notes.map((n) => [n.guid, n]));
  /** @type {Map<number, Note>} incoming note id -> local note */
  const noteMap = new Map();
  const dropTags = (/** @type {string[]} */ tags) =>
    options.importScheduling
      ? tags
      : tags.filter((x) => !['leech', 'marked'].includes(x.toLowerCase()));
  let missingType = 0;
  for (const an of pkg.notes) {
    const nt = ntMap.get(an.mid);
    if (!nt) {
      missingType++;
      continue;
    }
    const fields = nt.fields.map((_, i) => an.fields[i] ?? '');
    const tags = dropTags(an.tags);
    const local = notesByGuid.get(an.guid);
    if (local) {
      noteMap.set(an.id, local);
      const update =
        local.noteTypeId === nt.id &&
        (options.updatePolicy === 'always' ||
          (options.updatePolicy === 'ifNewer' && an.mod > local.mod));
      if (update) {
        const updated = { ...local, fields, tags, mod: an.mod, updatedAt: t };
        noteMap.set(an.id, updated);
        plan.puts.notes.push(updated);
        s.notes.updated++;
      } else s.notes.skipped++;
      continue;
    }
    /** @type {Note} */
    const note = {
      id: claim(ids.notes, an.id),
      guid: an.guid,
      noteTypeId: nt.id,
      fields,
      tags,
      mod: an.mod,
      updatedAt: t,
    };
    noteMap.set(an.id, note);
    plan.puts.notes.push(note);
    s.notes.added++;
  }
  if (missingType)
    s.unsupported.push(
      `${missingType} note(s) skipped: their note type is missing from the package`,
    );

  // ---------- cards ----------
  const revlogByCard = new Map();
  if (options.importScheduling) {
    for (const r of pkg.revlog) {
      const list = revlogByCard.get(r.cid);
      if (list) list.push(r);
      else revlogByCard.set(r.cid, [r]);
    }
  }
  const usedCardIds = new Set(ids.cards.keys());
  /** package card id -> id given here, when it had to change */
  /** @type {Map<number, number>} */
  const newCardIds = new Map();
  const midOfNote = new Map(pkg.notes.map((n) => [n.id, n.mid]));
  for (const ac of pkg.cards) {
    const note = noteMap.get(ac.nid);
    if (!note) {
      s.cards.skipped++;
      continue;
    }
    const nt = /** @type {NoteType} */ (ntMap.get(midOfNote.get(ac.nid) ?? -1));
    if (nt.kind === 'normal' && ac.ord >= nt.templates.length) {
      s.cards.skipped++;
      continue;
    }
    const deck = deckMap.get(ac.odid || ac.did) ?? fallbackDeck;
    const local = ids.cards.get(ac.id);
    const sameCard = local && local.noteId === note.id;
    const overwrite = sameCard && options.updatePolicy === 'always' && options.importScheduling;
    if (sameCard && !overwrite) {
      s.cards.skipped++;
      continue;
    }
    const { fields, method } = convertCard(ac, revlogByCard.get(ac.id) ?? [], {
      crt: pkg.crt,
      config: configOfDeck(deck.id),
      periods: ctx.periods,
      nowReal: ctx.nowReal,
      importScheduling: options.importScheduling,
    });
    s.scheduling[method]++;
    /** @type {Card} */
    const card = {
      id: sameCard ? ac.id : usedCardIds.has(ac.id) ? ctx.nextId(t) : ac.id,
      noteId: note.id,
      deckId: deck.id,
      ord: ac.ord,
      ...fields,
      buriedDay: null,
      // Anki flags 5-7 (pink, turquoise, purple) have no equivalent here
      flag: /** @type {Card['flag']} */ (
        options.importScheduling && (ac.flags & 7) <= 4 ? ac.flags & 7 : 0
      ),
      ankiData: ac.data || null,
      updatedAt: t,
    };
    usedCardIds.add(card.id);
    if (card.id !== ac.id) newCardIds.set(ac.id, card.id);
    plan.puts.cards.push(card);
    if (overwrite) s.cards.updated++;
    else s.cards.added++;
  }
  // a wait exported by this app (custom data): to the card's id here, if that card exists
  const known = new Set([...usedCardIds]);
  for (const card of plan.puts.cards) {
    const w = waitFromData(card.ankiData);
    if (!w || card.state !== 0) continue;
    const target = newCardIds.get(w.card) ?? w.card;
    if (known.has(target)) card.waitFor = { card: target, days: w.days };
  }
  return plan;
}
