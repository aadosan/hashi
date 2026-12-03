/**
 * Write an .apkg in the Legacy 2 format (SPEC §8): collection.anki21 (schema 11),
 * a dummy collection.anki2, meta = PackageMetadata{version: 2} and a JSON media map.
 *
 * References (github.com/ankitects/anki):
 * - package layout: rslib/src/import_export/package/colpkg/export.rs (dummy
 *   collection.anki2, media map), package/meta.rs (Legacy2 = collection.anki21, schema 11)
 * - tables: rslib/src/storage/schema11.sql
 * - JSON in col: rslib/src/notetype/schema11.rs (NotetypeSchema11, NoteFieldSchema11,
 *   CardTemplateSchema11), rslib/src/decks/schema11.rs (NormalDeckSchema11),
 *   rslib/src/deckconfig/schema11.rs (DeckConfSchema11)
 * - cards.data: rslib/src/storage/card/data.rs (pos, s, d, dr, decay, lrt, cd; our card
 *   wait in cd, see custom-data.js; rounded
 *   to 4/3/2/3 places)
 * - card due: new = position, review / day learning = days since col.crt, intraday
 *   learning = epoch seconds (rslib/src/card/mod.rs); left % 1000 = remaining steps
 * - revlog factor with FSRS = round(difficulty_shifted * 1000), difficulty_shifted =
 *   (D - 1) / 9 + 0.1 (rslib/src/scheduler/answering/revlog.rs, card/mod.rs)
 *
 * Due dates are stored on the study clock; they are converted to real time here.
 * Revlog timestamps are already real.
 */
import JSZip from 'jszip';
import { default_w } from 'ts-fsrs';
import { encodeMessage } from './proto.js';
import { realTime, studyTime } from '../sched/clock.js';
import { dayNumber, dayStart, DEFAULT_ROLLOVER_HOUR } from '../sched/day.js';
import { isInterdayLearning } from '../sched/queue.js';
import { validParams } from '../sched/fsrs.js';
import { subtreeIds, buildDeckTree } from '../model/decks.js';
import { stripHtmlPreservingEntities, decodeEntities } from '../text/html.js';
import { withWait, DECK_LANGUAGE_KEY, DECK_AI_ROLE_KEY } from './custom-data.js';

/** @typedef {import('../model/types.js').Card} Card */
/** @typedef {import('../model/types.js').Note} Note */
/** @typedef {import('../model/types.js').NoteType} NoteType */
/** @typedef {import('../model/types.js').Deck} Deck */
/** @typedef {import('../model/types.js').DeckConfig} DeckConfig */
/** @typedef {import('../sched/clock.js').FreezePeriod} FreezePeriod */

const FIELD_SEPARATOR = '\x1f';
/** FSRS-6 default decay (w[20]), for presets without optimized parameters. */
const DECAY = default_w[20];
/** Tags dropped when scheduling is not exported (SPEC §8, like Anki). */
const SCHEDULING_TAGS = new Set(['leech', 'marked']);

/**
 * @typedef {object} ExportData
 * @property {Deck[]} decks
 * @property {DeckConfig[]} deckConfigs
 * @property {NoteType[]} noteTypes
 * @property {Note[]} notes
 * @property {Card[]} cards
 */

/**
 * What to export: a deck with its subdecks (cards in them and their notes, like
 * Anki's "deck:X" export) or everything (deckId null). The Default deck is always
 * included because Anki expects deck 1.
 * @param {ExportData} all
 * @param {number | null} deckId
 * @returns {ExportData}
 */
export function selectForExport(all, deckId) {
  const tree = buildDeckTree(all.decks);
  const deckIds = new Set(deckId === null ? all.decks.map((d) => d.id) : subtreeIds(tree, deckId));
  const cards = all.cards.filter((c) => deckIds.has(c.deckId));
  const noteIds = new Set(cards.map((c) => c.noteId));
  const notes = all.notes.filter((n) => noteIds.has(n.id));
  const ntIds = new Set(notes.map((n) => n.noteTypeId));
  const decks = all.decks.filter((d) => deckIds.has(d.id) || d.id === 1);
  const configIds = new Set(decks.map((d) => d.configId));
  configIds.add(1);
  return {
    decks,
    deckConfigs: all.deckConfigs.filter((c) => configIds.has(c.id)),
    noteTypes: all.noteTypes.filter((nt) => ntIds.has(nt.id)),
    notes,
    cards,
  };
}

/**
 * Media filenames referenced by the notes: [sound:x] and src="x" in fields, and
 * url(x) for files starting with "_" in the note type CSS (Anki's convention for
 * fonts and other files used by templates).
 * @param {Note[]} notes
 * @param {NoteType[]} noteTypes
 */
export function mediaNames(notes, noteTypes) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @param {string} raw */
  const add = (raw) => {
    const name = decodeEntities(raw).trim();
    if (name && !/^(?:[a-z]+:)?\/\//i.test(name) && !name.startsWith('data:')) names.add(name);
  };
  for (const n of notes) {
    for (const f of n.fields) {
      for (const m of f.matchAll(/\[sound:([^\]]+)\]/g)) add(m[1]);
      for (const m of f.matchAll(
        /<(?:img|audio|video|source)\b[^>]*?\bsrc\s*=\s*(["']?)([^"'\s>]+)\1/gi,
      ))
        add(m[2]);
    }
  }
  const used = new Set(notes.map((n) => n.noteTypeId));
  for (const nt of noteTypes) {
    if (!used.has(nt.id)) continue;
    for (const m of nt.css.matchAll(/url\(\s*(["']?)(_[^"')]+)\1\s*\)/gi)) add(m[2]);
  }
  return [...names].sort();
}

/**
 * "1m" / "2h" / "3d" / "30s" -> minutes (Anki stores learning steps in minutes).
 * @param {string[]} steps
 */
export function stepsToMinutes(steps) {
  const unit = { s: 1 / 60, m: 1, h: 60, d: 1440 };
  return steps
    .map((s) => {
      const m = /^(\d+(?:\.\d+)?)([smhd])$/.exec(s.trim());
      return m ? Number(m[1]) * unit[/** @type {'s' | 'm' | 'h' | 'd'} */ (m[2])] : NaN;
    })
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** @param {number} v @param {number} places */
const round = (v, places) => Math.round(v * 10 ** places) / 10 ** places;

/** @param {string | null} raw */
function parseData(raw) {
  try {
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * @typedef {object} ExportContext
 * @property {number} crtDay           day index of col.crt
 * @property {boolean} includeScheduling
 * @property {(deckId: number) => DeckConfig} configFor
 * @property {FreezePeriod[]} periods
 * @property {number} nowReal
 * @property {number} rollover
 * @property {number} today            study day index (buried cards)
 */

/**
 * One cards row (schema 11). Columns: id, nid, did, ord, mod, usn, type, queue, due,
 * ivl, factor, reps, lapses, left, odue, odid, flags, data.
 * @param {Card} c
 * @param {ExportContext} ctx
 * @param {number} newPosition   position used when the card is exported as new
 */
export function cardRow(c, ctx, newPosition) {
  // our wait goes into the custom data (cd) Anki keeps but ignores
  const data = withWait(parseData(c.ankiData), c.waitFor);
  // scheduling keys are rewritten; unknown keys and custom data (cd) are kept
  for (const k of ['s', 'd', 'dr', 'decay', 'lrt']) delete data[k];
  const mod = Math.floor(c.updatedAt / 1000);
  const base = {
    id: c.id,
    nid: c.noteId,
    did: c.deckId,
    ord: c.ord,
    mod,
    usn: 0,
    odue: 0,
    odid: 0,
  };
  const asNew = !ctx.includeScheduling || c.state === 0;
  if (asNew) {
    return {
      ...base,
      type: 0,
      queue: ctx.includeScheduling && c.suspended ? -1 : 0,
      due: newPosition,
      ivl: 0,
      factor: 0,
      reps: ctx.includeScheduling ? c.reps : 0,
      lapses: ctx.includeScheduling ? c.lapses : 0,
      left: 0,
      flags: c.flag,
      data: JSON.stringify(data),
    };
  }
  const cfg = ctx.configFor(c.deckId);
  const dueReal = realTime(c.due, ctx.periods, ctx.nowReal);
  const learning = c.state === 1 || c.state === 3;
  const interday = learning && isInterdayLearning(c, ctx.rollover);
  const dueDays = dayNumber(dueReal, ctx.rollover) - ctx.crtDay;
  let queue = learning ? (interday ? 3 : 1) : 2;
  if (c.suspended) queue = -1;
  else if (c.buriedDay !== null && c.buriedDay >= ctx.today) queue = -2;
  const steps = c.state === 3 ? cfg.relearningSteps : cfg.learningSteps;
  /** @type {Record<string, unknown>} */
  const fsrs = {
    s: round(c.stability, 4),
    d: round(c.difficulty, 3),
    dr: round(cfg.desiredRetention, 2),
    // the preset's own decay: Anki computes retrievability with it
    decay: round(validParams(cfg.fsrsParams)?.[20] ?? DECAY, 3),
  };
  if (c.lastReview !== null)
    fsrs.lrt = Math.floor(realTime(c.lastReview, ctx.periods, ctx.nowReal) / 1000);
  return {
    ...base,
    type: c.state,
    queue,
    due: learning && !interday ? Math.floor(dueReal / 1000) : Math.max(0, dueDays),
    ivl: c.state === 2 || interday ? Math.max(0, c.scheduledDays) : 0,
    factor: 2500,
    reps: c.reps,
    lapses: c.lapses,
    left: learning ? Math.max(0, stepsToMinutes(steps).length - c.learningSteps) : 0,
    flags: c.flag,
    // Anki's key order (CardData): pos, s, d, dr, decay, lrt, cd
    data: JSON.stringify(orderData({ ...data, ...fsrs })),
  };
}

/** @param {Record<string, unknown>} d */
function orderData(d) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const k of ['pos', 's', 'd', 'dr', 'decay', 'lrt']) if (k in d) out[k] = d[k];
  for (const [k, v] of Object.entries(d)) if (!(k in out) && k !== 'cd') out[k] = v;
  if ('cd' in d && d.cd !== '' && d.cd !== '{}') out.cd = d.cd;
  return out;
}

/**
 * Revlog rows for a card. Columns: id, cid, usn, ease, ivl, lastIvl, factor, time, type.
 * @param {Card} c
 */
export function revlogRows(c) {
  return c.revlog.map((e) => ({
    id: e.t,
    cid: c.id,
    usn: 0,
    ease: e.rating,
    ivl: e.ivl,
    lastIvl: e.lastIvl,
    factor: e.rating > 0 ? Math.round(((e.difficulty - 1) / 9 + 0.1) * 1000) : 0,
    time: Math.min(Math.max(0, Math.round(e.duration)), 60_000),
    type: e.type,
  }));
}

/** @param {NoteType} nt */
export function noteTypeJson(nt) {
  const anki = /** @type {Record<string, any>} */ (nt.anki ?? {});
  return {
    id: nt.id,
    name: nt.name,
    type: nt.kind === 'cloze' ? 1 : 0,
    mod: Number(anki.mtime ?? Math.floor(nt.updatedAt / 1000)),
    usn: 0,
    sortf: nt.sortField,
    did: null,
    tmpls: nt.templates.map((t, ord) => ({
      name: t.name,
      ord,
      qfmt: t.qfmt,
      afmt: t.afmt,
      bqfmt: '',
      bafmt: '',
      did: null,
      bfont: '',
      bsize: 0,
      id: null,
    })),
    flds: nt.fields.map((f, ord) => ({
      name: f.name,
      ord,
      sticky: !!f.sticky,
      rtl: !!f.rtl,
      font: f.font ?? 'Arial',
      size: f.size ?? 20,
      description: '',
      plainText: false,
      collapsed: false,
      excludeFromSearch: false,
      id: null,
      tag: null,
      preventDeletion: false,
    })),
    css: nt.css,
    latexPre:
      '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    latexsvg: false,
    req: [],
    ...(nt.stockKind ? { originalStockKind: nt.stockKind } : {}),
  };
}

/** @param {Deck} d */
export function deckJson(d) {
  return {
    id: d.id,
    name: d.name,
    mod: Math.floor(d.updatedAt / 1000),
    usn: 0,
    lrnToday: [0, 0],
    revToday: [0, 0],
    newToday: [0, 0],
    timeToday: [0, 0],
    collapsed: false,
    browserCollapsed: false,
    desc: '',
    dyn: 0,
    conf: d.configId,
    extendNew: 0,
    extendRev: 0,
    // our own settings; Anki keeps unknown deck keys (core/apkg/custom-data.js)
    ...(d.language ? { [DECK_LANGUAGE_KEY]: d.language } : {}),
    ...(d.aiRole ? { [DECK_AI_ROLE_KEY]: d.aiRole } : {}),
  };
}

/** @param {DeckConfig} c */
export function deckConfigJson(c) {
  return {
    id: c.id,
    mod: Math.floor(c.updatedAt / 1000),
    name: c.name,
    usn: 0,
    maxTaken: 60,
    autoplay: true,
    timer: 0,
    replayq: true,
    new: {
      bury: c.buryNew,
      delays: stepsToMinutes(c.learningSteps),
      initialFactor: 2500,
      ints: [1, 4, 0],
      order: 1,
      perDay: c.newPerDay,
    },
    rev: {
      bury: c.buryReviews,
      ease4: 1.3,
      ivlFct: 1,
      maxIvl: c.maximumInterval,
      perDay: c.reviewsPerDay,
      hardFactor: 1.2,
    },
    lapse: {
      delays: stepsToMinutes(c.relearningSteps),
      leechAction: 1, // tag only
      leechFails: c.leechThreshold,
      minInt: 1,
      mult: 0,
    },
    dyn: false,
    desiredRetention: c.desiredRetention,
    sm2Retention: 0.9,
    easyDaysPercentages: c.easyDays?.length === 7 ? c.easyDays : [1, 1, 1, 1, 1, 1, 1],
    // as scheduled here: initial stabilities capped (core/sched/params.js)
    fsrsParams6: validParams(c.fsrsParams) ?? [],
  };
}

/**
 * Anki's field checksum: first 8 hex digits of sha1 of the stripped first field
 * (rslib/src/notes/mod.rs field_checksum).
 * @param {string} text
 */
async function checksum(text) {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return new DataView(digest).getUint32(0);
}

const SCHEMA11 = `
CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, scm integer NOT NULL,
  ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL, ls integer NOT NULL, conf text NOT NULL,
  models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL);
CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL, mod integer NOT NULL,
  usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL, sfld integer NOT NULL, csum integer NOT NULL,
  flags integer NOT NULL, data text NOT NULL);
CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL,
  mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL,
  ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL,
  odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL,
  ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL);
CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);
CREATE INDEX ix_notes_usn ON notes (usn);
CREATE INDEX ix_cards_usn ON cards (usn);
CREATE INDEX ix_revlog_usn ON revlog (usn);
CREATE INDEX ix_cards_nid ON cards (nid);
CREATE INDEX ix_cards_sched ON cards (did, queue, due);
CREATE INDEX ix_revlog_cid ON revlog (cid);
CREATE INDEX ix_notes_csum ON notes (csum);
`;

/**
 * @typedef {object} WriteOptions
 * @property {any} SQL                  initialized sql.js module
 * @property {boolean} includeScheduling
 * @property {FreezePeriod[]} periods
 * @property {number} nowReal
 * @property {number} [rolloverHour]
 * @property {{name: string, data: Uint8Array}[]} [media]  files to include
 * @property {(step: string, fraction: number) => void} [onProgress]
 */

/**
 * @param {ExportData} data   already selected (selectForExport)
 * @param {WriteOptions} o
 * @returns {Promise<{bytes: Uint8Array, counts: {notes: number, cards: number, revlog: number, media: number}}>}
 */
export async function writePackage(data, o) {
  const progress = o.onProgress ?? (() => {});
  const rollover = o.rolloverHour ?? DEFAULT_ROLLOVER_HOUR;
  // Collection creation at the start of the earliest relevant day, so no due day is negative.
  const earliest = Math.min(
    o.nowReal,
    ...data.notes.map((n) => n.id),
    ...data.cards.flatMap((c) => c.revlog.map((e) => e.t)),
  );
  const crtDay = dayNumber(earliest, rollover);
  const crt = Math.floor(dayStart(crtDay, rollover) / 1000);
  const configById = new Map(data.deckConfigs.map((c) => [c.id, c]));
  const deckById = new Map(data.decks.map((d) => [d.id, d]));
  /** @param {number} deckId */
  const configFor = (deckId) =>
    /** @type {DeckConfig} */ (
      configById.get(deckById.get(deckId)?.configId ?? 1) ??
        configById.get(1) ??
        data.deckConfigs[0]
    );
  /** @type {ExportContext} */
  const ctx = {
    crtDay,
    includeScheduling: o.includeScheduling,
    configFor,
    periods: o.periods,
    nowReal: o.nowReal,
    rollover,
    today: dayNumber(studyTime(o.nowReal, o.periods), rollover), // buriedDay is a study day
  };

  const SQL = o.SQL;
  const db = new SQL.Database();
  let revlogCount = 0;
  try {
    db.exec(SCHEMA11);
    const ntById = new Map(data.noteTypes.map((nt) => [nt.id, nt]));
    const maxPos = Math.max(0, ...data.cards.map((c) => c.position));
    const conf = {
      nextPos: maxPos + 1,
      estTimes: true,
      activeDecks: [1],
      sortType: 'noteFld',
      timeLim: 0,
      sortBackwards: false,
      addToCur: true,
      curDeck: 1,
      newSpread: 0,
      dueCounts: true,
      curModel: data.noteTypes[0]?.id ?? null,
      collapseTime: 1200,
      schedVer: 2,
    };
    db.run('INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, ?)', [
      crt,
      o.nowReal,
      o.nowReal,
      JSON.stringify(conf),
      JSON.stringify(
        Object.fromEntries(data.noteTypes.map((nt) => [String(nt.id), noteTypeJson(nt)])),
      ),
      JSON.stringify(Object.fromEntries(data.decks.map((d) => [String(d.id), deckJson(d)]))),
      JSON.stringify(
        Object.fromEntries(data.deckConfigs.map((c) => [String(c.id), deckConfigJson(c)])),
      ),
      '{}',
    ]);

    progress('notes', 0.2);
    const noteStmt = db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?)');
    for (const n of data.notes) {
      const nt = ntById.get(n.noteTypeId);
      const tags = o.includeScheduling
        ? n.tags
        : n.tags.filter((t) => !SCHEDULING_TAGS.has(t.toLowerCase()));
      const sortIdx = Math.min(nt?.sortField ?? 0, n.fields.length - 1);
      const sfld = decodeEntities(stripHtmlPreservingEntities(n.fields[sortIdx] ?? ''));
      const csum = await checksum(decodeEntities(stripHtmlPreservingEntities(n.fields[0] ?? '')));
      noteStmt.run([
        n.id,
        n.guid,
        n.noteTypeId,
        n.mod,
        tags.length ? ` ${tags.join(' ')} ` : '',
        n.fields.join(FIELD_SEPARATOR),
        sfld,
        csum,
        '',
      ]);
    }
    noteStmt.free();

    progress('cards', 0.4);
    const cardStmt = db.prepare(
      'INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const revStmt = db.prepare('INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    /** @type {Set<number>} */
    const revIds = new Set();
    let nextNewPos = maxPos + 1;
    for (const c of data.cards) {
      const cardData = parseData(c.ankiData);
      const position =
        c.state === 0 ? c.position : typeof cardData.pos === 'number' ? cardData.pos : nextNewPos++;
      const r = cardRow(c, ctx, position);
      cardStmt.run([
        r.id,
        r.nid,
        r.did,
        r.ord,
        r.mod,
        r.usn,
        r.type,
        r.queue,
        r.due,
        r.ivl,
        r.factor,
        r.reps,
        r.lapses,
        r.left,
        r.odue,
        r.odid,
        r.flags,
        r.data,
      ]);
      if (!o.includeScheduling) continue;
      for (const e of revlogRows(c)) {
        // revlog ids are timestamps and must be unique
        while (revIds.has(e.id)) e.id++;
        revIds.add(e.id);
        revStmt.run([e.id, e.cid, e.usn, e.ease, e.ivl, e.lastIvl, e.factor, e.time, e.type]);
        revlogCount++;
      }
    }
    cardStmt.free();
    revStmt.free();
    progress('database', 0.6);
    const bytes = db.export();

    const zip = new JSZip();
    zip.file('collection.anki21', bytes);
    zip.file('collection.anki2', dummyCollection(SQL, crt, o.nowReal));
    zip.file('meta', encodeMessage([[1, 2]]));
    const media = o.media ?? [];
    zip.file('media', JSON.stringify(Object.fromEntries(media.map((m, i) => [String(i), m.name]))));
    media.forEach((m, i) => zip.file(String(i), m.data));
    progress('zip', 0.8);
    const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    progress('done', 1);
    return {
      bytes: out,
      counts: {
        notes: data.notes.length,
        cards: data.cards.length,
        revlog: revlogCount,
        media: media.length,
      },
    };
  } finally {
    db.close();
  }
}

/**
 * Old clients open collection.anki2; Anki writes an empty schema 11 collection there
 * (package/colpkg/export.rs write_dummy_collection).
 * @param {any} SQL
 * @param {number} crt
 * @param {number} nowReal
 */
function dummyCollection(SQL, crt, nowReal) {
  const db = new SQL.Database();
  try {
    db.exec(SCHEMA11);
    db.run("INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, '{}', '{}', '{}', '{}', '{}')", [
      crt,
      nowReal,
      nowReal,
    ]);
    return db.export();
  } finally {
    db.close();
  }
}
