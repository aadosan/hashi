/**
 * Read an .apkg package into plain objects (no app model yet).
 *
 * Formats (rslib/src/import_export/package/meta.rs):
 * - meta file present: protobuf PackageMetadata (proto/anki/import_export.proto), version
 *   1 = Legacy1 (collection.anki2), 2 = Legacy2 (collection.anki21), 3 = Latest
 *   (collection.anki21b, zstd-compressed, schema 18).
 * - no meta: Legacy2 if collection.anki21 exists, else Legacy1.
 * Media list: "media" file; JSON {"0": "name"} for legacy, zstd + protobuf MediaEntries
 * for Latest (rslib/src/import_export/package/media.rs). Media files are zip entries named
 * by index; zstd-compressed in Latest.
 * Schema 11 tables: rslib/src/storage/schema11.sql. Schema 18 adds notetypes / fields /
 * templates / decks / deck_config tables with protobuf config blobs
 * (rslib/src/storage/upgrades/schema14_upgrade.sql, schema15_upgrade.sql).
 */
import JSZip from 'jszip';
import { decompress as zstdDecompress } from 'fzstd';
import { message } from './proto.js';
import { deckExtras } from './custom-data.js';
import { isStudyLanguage } from '../lang/languages.js';

/**
 * @typedef {object} AnkiField
 * @property {string} name
 * @property {boolean} sticky
 * @property {boolean} rtl
 * @property {string} font
 * @property {number} size
 */

/**
 * @typedef {object} AnkiTemplate
 * @property {string} name
 * @property {string} qfmt
 * @property {string} afmt
 */

/**
 * @typedef {object} AnkiNoteType
 * @property {number} id
 * @property {string} name
 * @property {'normal' | 'cloze'} kind
 * @property {number} mtime        seconds
 * @property {number} sortField
 * @property {string} css
 * @property {number} stockKind    OriginalStockKind
 * @property {AnkiField[]} fields
 * @property {AnkiTemplate[]} templates
 */

/**
 * @typedef {object} AnkiDeck
 * @property {number} id
 * @property {string} name         "::"-separated
 * @property {number} configId
 * @property {boolean} filtered
 * @property {number} mtime
 * @property {import('../lang/languages.js').StudyLanguage} [language]  this app's, kept in the deck JSON
 * @property {'all' | 'vocab' | 'phrase' | 'grammar'} [aiRole]
 */

/**
 * @typedef {object} AnkiDeckConfig
 * @property {number} id
 * @property {string} name
 * @property {number} newPerDay
 * @property {number} reviewsPerDay
 * @property {number[]} learnSteps     minutes
 * @property {number[]} relearnSteps   minutes
 * @property {number} maximumInterval
 * @property {boolean} buryNew
 * @property {boolean} buryReviews
 * @property {number} leechThreshold
 * @property {number} desiredRetention
 * @property {number[]} easyDays     Anki easy_days_percentages (Monday first, [] = all normal)
 * @property {number[]} fsrsParams   Anki fsrs_params_6 ([] = defaults)
 * @property {number} mtime
 */

/**
 * @typedef {object} AnkiNote
 * @property {number} id
 * @property {string} guid
 * @property {number} mid
 * @property {number} mod      seconds
 * @property {string[]} tags
 * @property {string[]} fields
 */

/**
 * @typedef {object} AnkiCard
 * @property {number} id
 * @property {number} nid
 * @property {number} did
 * @property {number} ord
 * @property {number} mod
 * @property {number} type     0 new, 1 learn, 2 review, 3 relearn
 * @property {number} queue    -3 user buried, -2 sched buried, -1 suspended, 0 new, 1 learn, 2 review, 3 day learn, 4 preview
 * @property {number} due
 * @property {number} ivl
 * @property {number} factor
 * @property {number} reps
 * @property {number} lapses
 * @property {number} left
 * @property {number} odue
 * @property {number} odid
 * @property {number} flags
 * @property {string} data
 */

/**
 * @typedef {object} AnkiRevlog
 * @property {number} id      ms timestamp
 * @property {number} cid
 * @property {number} ease    0 manual, 1-4
 * @property {number} ivl
 * @property {number} lastIvl
 * @property {number} factor
 * @property {number} time    ms
 * @property {number} type
 */

/**
 * @typedef {object} AnkiPackage
 * @property {1 | 2 | 3} version
 * @property {number} crt       collection creation, seconds
 * @property {AnkiNoteType[]} noteTypes
 * @property {AnkiDeck[]} decks
 * @property {AnkiDeckConfig[]} deckConfigs
 * @property {AnkiNote[]} notes
 * @property {AnkiCard[]} cards
 * @property {AnkiRevlog[]} revlog
 * @property {{index: string, name: string}[]} media
 * @property {(index: string) => Promise<Uint8Array | null>} readMedia
 * @property {string[]} warnings
 */

const FIELD_SEPARATOR = '\x1f';

/**
 * @param {Uint8Array | ArrayBuffer} bytes
 * @param {{SQL: any, onProgress?: (step: string, fraction: number) => void}} deps
 *   SQL: the initialized sql.js module (initSqlJs result)
 * @returns {Promise<AnkiPackage>}
 */
export async function readPackage(bytes, { SQL, onProgress = () => {} }) {
  onProgress('unzip', 0);
  const zip = await JSZip.loadAsync(bytes);
  /** @type {string[]} */
  const warnings = [];

  // ----- version -----
  /** @type {1 | 2 | 3} */
  let version;
  const metaFile = zip.file('meta');
  if (metaFile) {
    const v = message(await metaFile.async('uint8array')).int(1);
    if (v < 1 || v > 3)
      throw new Error('This package was made by a newer Anki version and is not supported.');
    version = /** @type {1 | 2 | 3} */ (v);
  } else {
    version = zip.file('collection.anki21') ? 2 : 1;
  }
  const compressed = version === 3;
  const collectionName = { 1: 'collection.anki2', 2: 'collection.anki21', 3: 'collection.anki21b' }[
    version
  ];
  const colFile = zip.file(collectionName);
  if (!colFile) throw new Error(`${collectionName} is missing from the package.`);

  onProgress('collection', 0.1);
  let dbBytes = await colFile.async('uint8array');
  if (compressed) dbBytes = zstdDecompress(dbBytes);

  onProgress('database', 0.2);
  const db = openDatabase(SQL, dbBytes);
  try {
    const crt = scalar(db, 'SELECT crt FROM col') ?? 0;
    const schema18 = version === 3 || tableExists(db, 'notetypes');
    const noteTypes = schema18 ? readNoteTypes18(db) : readNoteTypes11(db);
    const decks = schema18 ? readDecks18(db) : readDecks11(db);
    const deckConfigs = schema18 ? readDeckConfigs18(db) : readDeckConfigs11(db);
    onProgress('notes', 0.35);
    const notes = rows(db, 'SELECT id, guid, mid, mod, tags, flds FROM notes').map((r) => ({
      id: Number(r.id),
      guid: String(r.guid),
      mid: Number(r.mid),
      mod: Number(r.mod),
      tags: String(r.tags).split(/\s+/).filter(Boolean),
      fields: String(r.flds).split(FIELD_SEPARATOR),
    }));
    onProgress('cards', 0.5);
    const cards = rows(
      db,
      'SELECT id, nid, did, ord, mod, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data FROM cards',
    ).map((r) => ({
      id: Number(r.id),
      nid: Number(r.nid),
      did: Number(r.did),
      ord: Number(r.ord),
      mod: Number(r.mod),
      type: Number(r.type),
      queue: Number(r.queue),
      due: Number(r.due),
      ivl: Number(r.ivl),
      factor: Number(r.factor),
      reps: Number(r.reps),
      lapses: Number(r.lapses),
      left: Number(r.left),
      odue: Number(r.odue),
      odid: Number(r.odid),
      flags: Number(r.flags),
      data: String(r.data ?? ''),
    }));
    onProgress('revlog', 0.6);
    const revlog = rows(
      db,
      'SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM revlog',
    ).map((r) => ({
      id: Number(r.id),
      cid: Number(r.cid),
      ease: Number(r.ease),
      ivl: Number(r.ivl),
      lastIvl: Number(r.lastIvl),
      factor: Number(r.factor),
      time: Number(r.time),
      type: Number(r.type),
    }));

    // ----- media -----
    onProgress('media', 0.7);
    const media = await readMediaList(zip, compressed);

    return {
      version,
      crt: Number(crt),
      noteTypes,
      decks,
      deckConfigs,
      notes,
      cards,
      revlog,
      media,
      readMedia: async (index) => {
        const f = zip.file(index);
        if (!f) return null;
        const data = await f.async('uint8array');
        return compressed ? zstdDecompress(data) : data;
      },
      warnings,
    };
  } finally {
    db.close();
  }
}

/**
 * Open the SQLite file with sql.js. Schema 18 declares columns with Anki's custom
 * `unicase` collation, which sql.js cannot register; reading fails on some tables
 * unless the collation is removed from the schema text. Table scans do not depend
 * on it. (Same approach as srs-converter's database.ts.)
 * @param {any} SQL
 * @param {Uint8Array} bytes
 */
function openDatabase(SQL, bytes) {
  let db = new SQL.Database(bytes);
  const needsPatch =
    db.exec("SELECT 1 FROM sqlite_master WHERE sql LIKE '%unicase%' LIMIT 1").length > 0;
  if (needsPatch) {
    db.exec('PRAGMA writable_schema=ON');
    db.exec(
      "UPDATE sqlite_master SET sql = REPLACE(sql, ' COLLATE unicase', '') WHERE sql LIKE '%unicase%'",
    );
    const patched = db.export();
    db.close();
    db = new SQL.Database(patched);
  }
  return db;
}

/**
 * @param {any} db
 * @param {string} sql
 * @returns {Record<string, any>[]}
 */
function rows(db, sql) {
  const stmt = db.prepare(sql);
  /** @type {Record<string, any>[]} */
  const out = [];
  try {
    while (stmt.step()) out.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return out;
}

/** @param {any} db @param {string} sql */
function scalar(db, sql) {
  const res = db.exec(sql);
  return res.length ? res[0].values[0]?.[0] : undefined;
}

/** @param {any} db @param {string} name */
function tableExists(db, name) {
  return db.exec(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='${name}'`).length > 0;
}

/** @param {unknown} v */
const toBytes = (v) => (v instanceof Uint8Array ? v : new Uint8Array(0));

// ---------- schema 11 (JSON in col table) ----------

/** @param {any} db @param {string} column */
function colJson(db, column) {
  const raw = scalar(db, `SELECT ${column} FROM col`);
  if (!raw) return {};
  try {
    return JSON.parse(String(raw));
  } catch {
    return {};
  }
}

/**
 * Ref: rslib/src/notetype/schema11.rs (NotetypeSchema11, NoteFieldSchema11, CardTemplateSchema11).
 * @param {any} db
 * @returns {AnkiNoteType[]}
 */
function readNoteTypes11(db) {
  return Object.values(colJson(db, 'models')).map((m) => {
    const flds = [...(m.flds ?? [])].sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
    const tmpls = [...(m.tmpls ?? [])].sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
    return {
      id: Number(m.id),
      name: String(m.name ?? ''),
      kind: m.type === 1 ? 'cloze' : 'normal',
      mtime: Number(m.mod ?? 0),
      sortField: Number(m.sortf ?? 0),
      css: String(m.css ?? ''),
      stockKind: Number(m.originalStockKind ?? 0),
      fields: flds.map((f) => ({
        name: String(f.name),
        sticky: !!f.sticky,
        rtl: !!f.rtl,
        font: String(f.font ?? 'Arial'),
        size: Number(f.size ?? 20),
      })),
      templates: tmpls.map((t) => ({
        name: String(t.name),
        qfmt: String(t.qfmt ?? ''),
        afmt: String(t.afmt ?? ''),
      })),
    };
  });
}

/**
 * @param {any} db
 * @returns {AnkiDeck[]}
 */
function readDecks11(db) {
  return Object.values(colJson(db, 'decks')).map((d) => ({
    id: Number(d.id),
    name: String(d.name),
    configId: Number(d.conf ?? 1),
    filtered: !!d.dyn,
    mtime: Number(d.mod ?? 0),
    ...deckExtras(d, isStudyLanguage),
  }));
}

/**
 * Ref: rslib/src/deckconfig/schema11.rs (DeckConfSchema11: new.delays/perDay/bury,
 * rev.perDay/maxIvl/bury, lapse.delays/leechFails, desiredRetention).
 * @param {any} db
 * @returns {AnkiDeckConfig[]}
 */
function readDeckConfigs11(db) {
  return Object.values(colJson(db, 'dconf')).map((c) => ({
    id: Number(c.id),
    name: String(c.name ?? 'Default'),
    newPerDay: Number(c.new?.perDay ?? 20),
    reviewsPerDay: Number(c.rev?.perDay ?? 200),
    learnSteps: (c.new?.delays ?? [1, 10]).map(Number),
    relearnSteps: (c.lapse?.delays ?? [10]).map(Number),
    maximumInterval: Number(c.rev?.maxIvl ?? 36500),
    buryNew: !!c.new?.bury,
    buryReviews: !!c.rev?.bury,
    leechThreshold: Number(c.lapse?.leechFails ?? 8),
    desiredRetention: Number(c.desiredRetention ?? 0.9),
    easyDays: (c.easyDaysPercentages ?? []).map(Number),
    fsrsParams: (c.fsrsParams6 ?? []).map(Number),
    mtime: Number(c.mod ?? 0),
  }));
}

// ---------- schema 18 (tables with protobuf blobs) ----------

/**
 * Notetype.Config: 1 kind, 2 sort_field_idx, 3 css, 9 original_stock_kind.
 * Field.Config: 1 sticky, 2 rtl, 3 font_name, 4 font_size.
 * Template.Config: 1 q_format, 2 a_format. (proto/anki/notetypes.proto)
 * @param {any} db
 * @returns {AnkiNoteType[]}
 */
function readNoteTypes18(db) {
  const fieldsBy = new Map();
  for (const r of rows(db, 'SELECT ntid, ord, name, config FROM fields ORDER BY ntid, ord')) {
    const c = message(toBytes(r.config));
    const list = fieldsBy.get(Number(r.ntid)) ?? [];
    list.push({
      name: String(r.name),
      sticky: c.bool(1),
      rtl: c.bool(2),
      font: c.string(3) || 'Arial',
      size: c.int(4) || 20,
    });
    fieldsBy.set(Number(r.ntid), list);
  }
  const tmplsBy = new Map();
  for (const r of rows(db, 'SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord')) {
    const c = message(toBytes(r.config));
    const list = tmplsBy.get(Number(r.ntid)) ?? [];
    list.push({ name: String(r.name), qfmt: c.string(1), afmt: c.string(2) });
    tmplsBy.set(Number(r.ntid), list);
  }
  return rows(db, 'SELECT id, name, mtime_secs, config FROM notetypes').map((r) => {
    const c = message(toBytes(r.config));
    const id = Number(r.id);
    return {
      id,
      name: String(r.name),
      kind: c.int(1) === 1 ? 'cloze' : 'normal',
      mtime: Number(r.mtime_secs),
      sortField: c.int(2),
      css: c.string(3),
      stockKind: c.int(9),
      fields: fieldsBy.get(id) ?? [],
      templates: tmplsBy.get(id) ?? [],
    };
  });
}

/**
 * Deck names use \x1f between components in schema 18 (rslib/src/decks/name.rs).
 * kind blob: Deck.KindContainer {1 normal, 2 filtered}; Normal.config_id = 1 (proto/anki/decks.proto).
 * @param {any} db
 * @returns {AnkiDeck[]}
 */
function readDecks18(db) {
  return rows(db, 'SELECT id, name, mtime_secs, common, kind FROM decks').map((r) => {
    const kind = message(toBytes(r.kind));
    const filtered = kind.has(2);
    // Deck.Common.other (255): deck JSON keys Anki does not know, ours among them
    let other;
    try {
      other = JSON.parse(message(toBytes(r.common)).string(255) || '{}');
    } catch {
      other = {};
    }
    return {
      id: Number(r.id),
      name: String(r.name).split('\x1f').join('::'),
      configId: filtered ? 1 : kind.sub(1).int(1) || 1,
      filtered,
      mtime: Number(r.mtime_secs),
      ...deckExtras(other, isStudyLanguage),
    };
  });
}

/**
 * DeckConfig.Config: 1 learn_steps, 2 relearn_steps, 9 new_per_day, 10 reviews_per_day,
 * 16 maximum_review_interval, 22 leech_threshold, 27 bury_new, 28 bury_reviews,
 * 37 desired_retention, 4 easy_days_percentages, 6 fsrs_params_6
 * (proto/anki/deck_config.proto).
 * @param {any} db
 * @returns {AnkiDeckConfig[]}
 */
function readDeckConfigs18(db) {
  return rows(db, 'SELECT id, name, mtime_secs, config FROM deck_config').map((r) => {
    const c = message(toBytes(r.config));
    return {
      id: Number(r.id),
      name: String(r.name),
      newPerDay: c.int(9),
      reviewsPerDay: c.int(10),
      learnSteps: c.floats(1),
      relearnSteps: c.floats(2),
      maximumInterval: c.int(16) || 36500,
      buryNew: c.bool(27),
      buryReviews: c.bool(28),
      leechThreshold: c.int(22) || 8,
      desiredRetention: c.float(37) || 0.9,
      easyDays: c.floats(4),
      fsrsParams: c.floats(6),
      mtime: Number(r.mtime_secs),
    };
  });
}

// ---------- media list ----------

/**
 * MediaEntries { repeated MediaEntry entries = 1 }, MediaEntry { 1 name, 2 size, 3 sha1,
 * 255 legacy_zip_filename }. The zip entry name is the entry's position unless
 * legacy_zip_filename is set.
 * @param {JSZip} zip
 * @param {boolean} compressed
 */
async function readMediaList(zip, compressed) {
  const f = zip.file('media');
  if (!f) return [];
  let data = await f.async('uint8array');
  if (compressed) {
    data = zstdDecompress(data);
    return message(data)
      .messages(1)
      .map((e, i) => ({ index: e.has(255) ? String(e.int(255)) : String(i), name: e.string(1) }));
  }
  const text = new TextDecoder().decode(data).trim();
  if (!text) return [];
  /** @type {Record<string, string>} */
  const map = JSON.parse(text);
  return Object.entries(map).map(([index, name]) => ({ index, name }));
}
