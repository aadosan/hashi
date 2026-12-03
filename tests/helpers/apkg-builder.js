/**
 * Build synthetic .apkg packages in all three formats for tests.
 * Schema 11 follows rslib/src/storage/schema11.sql; schema 18 adds the tables from
 * rslib/src/storage/upgrades (schema14/15/17), with `COLLATE unicase` on name columns
 * like real Anki files. Latest-format files are zstd frames made of raw blocks.
 */
import initSqlJs from 'sql.js';
import JSZip from 'jszip';
import { encodeMessage } from '../../src/core/apkg/proto.js';

/** @type {Promise<any> | null} */
let sqlPromise = null;
export const getSql = () => (sqlPromise ??= initSqlJs());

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
`;

const SCHEMA18_EXTRA = `
CREATE TABLE deck_config (id integer PRIMARY KEY NOT NULL, name text NOT NULL, mtime_secs integer NOT NULL,
  usn integer NOT NULL, config blob NOT NULL);
CREATE TABLE config (KEY text NOT NULL PRIMARY KEY, usn integer NOT NULL, mtime_secs integer NOT NULL, val blob NOT NULL) without rowid;
CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL, config blob NOT NULL,
  PRIMARY KEY (ntid, ord)) without rowid;
CREATE TABLE templates (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL, mtime_secs integer NOT NULL,
  usn integer NOT NULL, config blob NOT NULL, PRIMARY KEY (ntid, ord)) without rowid;
CREATE TABLE notetypes (id integer NOT NULL PRIMARY KEY, name text NOT NULL, mtime_secs integer NOT NULL,
  usn integer NOT NULL, config blob NOT NULL);
CREATE TABLE decks (id integer PRIMARY KEY NOT NULL, name text NOT NULL, mtime_secs integer NOT NULL,
  usn integer NOT NULL, common blob NOT NULL, kind blob NOT NULL);
CREATE TABLE tags (tag text NOT NULL PRIMARY KEY, usn integer NOT NULL, collapsed boolean NOT NULL, config blob NULL) without rowid;
`;

/**
 * @typedef {object} PackageSpec
 * @property {number} [crt]
 * @property {{id: number, name: string, kind?: 'normal' | 'cloze', mtime?: number, css?: string, stockKind?: number,
 *   sortField?: number, fields: string[], templates: {name: string, qfmt: string, afmt: string}[]}[]} noteTypes
 * @property {{id: number, name: string, configId?: number, filtered?: boolean, extra?: Record<string, unknown>}[]} decks
 * @property {{id: number, name: string, newPerDay?: number, reviewsPerDay?: number, learnSteps?: number[],
 *   relearnSteps?: number[], desiredRetention?: number}[]} [deckConfigs]
 * @property {{id: number, guid: string, mid: number, mod?: number, tags?: string[], fields: string[]}[]} notes
 * @property {Partial<import('../../src/core/apkg/read.js').AnkiCard>[]} cards
 * @property {Partial<import('../../src/core/apkg/read.js').AnkiRevlog>[]} [revlog]
 * @property {{name: string, data: Uint8Array}[]} [media]
 */

/** Wrap bytes in a zstd frame of raw (uncompressed) blocks. @param {Uint8Array} data */
export function rawZstd(data) {
  const MAX = 131072;
  /** @type {Uint8Array[]} */
  const parts = [Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd, 0xe0])];
  const fcs = new Uint8Array(8);
  new DataView(fcs.buffer).setBigUint64(0, BigInt(data.length), true);
  parts.push(fcs);
  const n = Math.max(1, Math.ceil(data.length / MAX));
  for (let i = 0; i < n; i++) {
    const b = data.subarray(i * MAX, (i + 1) * MAX);
    const h = (i === n - 1 ? 1 : 0) | (b.length << 3);
    parts.push(Uint8Array.from([h & 255, (h >> 8) & 255, (h >> 16) & 255]), b);
  }
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const cardDefaults = {
  ord: 0,
  mod: 0,
  type: 0,
  queue: 0,
  due: 0,
  ivl: 0,
  factor: 0,
  reps: 0,
  lapses: 0,
  left: 0,
  odue: 0,
  odid: 0,
  flags: 0,
  data: '',
};

/**
 * @param {PackageSpec} spec
 * @param {1 | 2 | 3} version
 * @returns {Promise<Uint8Array>}
 */
export async function buildPackage(spec, version) {
  const SQL = await getSql();
  const db = new SQL.Database();
  const schema18 = version === 3;
  db.exec(SCHEMA11 + (schema18 ? SCHEMA18_EXTRA : ''));
  const crt = spec.crt ?? 1_700_000_000;
  const configs = spec.deckConfigs ?? [{ id: 1, name: 'Default' }];

  if (!schema18) {
    const models = Object.fromEntries(
      spec.noteTypes.map((nt) => [
        String(nt.id),
        {
          id: nt.id,
          name: nt.name,
          type: nt.kind === 'cloze' ? 1 : 0,
          mod: nt.mtime ?? 0,
          sortf: nt.sortField ?? 0,
          css: nt.css ?? '.card {}',
          originalStockKind: nt.stockKind ?? 0,
          flds: nt.fields.map((name, ord) => ({
            name,
            ord,
            sticky: false,
            rtl: false,
            font: 'Arial',
            size: 20,
          })),
          tmpls: nt.templates.map((t, ord) => ({ ...t, ord, bqfmt: '', bafmt: '', did: null })),
        },
      ]),
    );
    const decks = Object.fromEntries(
      spec.decks.map((d) => [
        String(d.id),
        {
          id: d.id,
          name: d.name,
          conf: d.configId ?? 1,
          dyn: d.filtered ? 1 : 0,
          mod: 0,
          ...d.extra,
        },
      ]),
    );
    const dconf = Object.fromEntries(
      configs.map((c) => [
        String(c.id),
        {
          id: c.id,
          name: c.name,
          mod: 0,
          new: { perDay: c.newPerDay ?? 20, delays: c.learnSteps ?? [1, 10], bury: false },
          rev: { perDay: c.reviewsPerDay ?? 200, maxIvl: 36500, bury: false },
          lapse: { delays: c.relearnSteps ?? [10], leechFails: 8 },
          desiredRetention: c.desiredRetention ?? 0.9,
        },
      ]),
    );
    db.run('INSERT INTO col VALUES (1, ?, 0, 0, 11, 0, 0, 0, ?, ?, ?, ?, ?)', [
      crt,
      '{}',
      JSON.stringify(models),
      JSON.stringify(decks),
      JSON.stringify(dconf),
      '{}',
    ]);
  } else {
    db.run("INSERT INTO col VALUES (1, ?, 0, 0, 18, 0, 0, 0, '', '', '', '', '')", [crt]);
    for (const nt of spec.noteTypes) {
      db.run('INSERT INTO notetypes VALUES (?, ?, ?, 0, ?)', [
        nt.id,
        nt.name,
        nt.mtime ?? 0,
        encodeMessage([
          [1, nt.kind === 'cloze' ? 1 : 0],
          [2, nt.sortField ?? 0],
          [3, nt.css ?? '.card {}'],
          [9, nt.stockKind ?? 0],
        ]),
      ]);
      nt.fields.forEach((name, ord) =>
        db.run('INSERT INTO fields VALUES (?, ?, ?, ?)', [
          nt.id,
          ord,
          name,
          encodeMessage([[4, 20]]),
        ]),
      );
      nt.templates.forEach((t, ord) =>
        db.run('INSERT INTO templates VALUES (?, ?, ?, 0, 0, ?)', [
          nt.id,
          ord,
          t.name,
          encodeMessage([
            [1, t.qfmt],
            [2, t.afmt],
          ]),
        ]),
      );
    }
    for (const d of spec.decks) {
      const kind = d.filtered
        ? encodeMessage([[2, encodeMessage([[1, true]])]])
        : encodeMessage([[1, encodeMessage([[1, d.configId ?? 1]])]]);
      db.run('INSERT INTO decks VALUES (?, ?, 0, 0, ?, ?)', [
        d.id,
        d.name.split('::').join('\x1f'),
        // Deck.Common.other: the deck JSON keys Anki does not know
        d.extra ? encodeMessage([[255, JSON.stringify(d.extra)]]) : new Uint8Array(0),
        kind,
      ]);
    }
    for (const c of configs) {
      db.run('INSERT INTO deck_config VALUES (?, ?, 0, 0, ?)', [
        c.id,
        c.name,
        encodeMessage([
          [1, { floats: c.learnSteps ?? [1, 10] }],
          [2, { floats: c.relearnSteps ?? [10] }],
          [9, c.newPerDay ?? 20],
          [10, c.reviewsPerDay ?? 200],
          [16, 36500],
          [22, 8],
          [37, { float: c.desiredRetention ?? 0.9 }],
        ]),
      ]);
    }
    // mark name columns with Anki's custom collation, like real files
    db.exec('PRAGMA writable_schema=ON');
    db.exec(
      "UPDATE sqlite_master SET sql = REPLACE(sql, 'name text NOT NULL', 'name text NOT NULL COLLATE unicase') WHERE type = 'table'",
    );
  }

  for (const n of spec.notes) {
    db.run('INSERT INTO notes VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, 0, ?)', [
      n.id,
      n.guid,
      n.mid,
      n.mod ?? 0,
      ` ${(n.tags ?? []).join(' ')} `,
      n.fields.join('\x1f'),
      n.fields[0] ?? '',
      '',
    ]);
  }
  for (const c of spec.cards) {
    const x = { ...cardDefaults, ...c };
    db.run('INSERT INTO cards VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      x.id,
      x.nid,
      x.did,
      x.ord,
      x.mod,
      x.type,
      x.queue,
      x.due,
      x.ivl,
      x.factor,
      x.reps,
      x.lapses,
      x.left,
      x.odue,
      x.odid,
      x.flags,
      x.data,
    ]);
  }
  for (const r of spec.revlog ?? []) {
    db.run('INSERT INTO revlog VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)', [
      r.id,
      r.cid,
      r.ease ?? 3,
      r.ivl ?? 1,
      r.lastIvl ?? 0,
      r.factor ?? 2500,
      r.time ?? 5000,
      r.type ?? 1,
    ]);
  }
  const dbBytes = db.export();
  db.close();

  const zip = new JSZip();
  const media = spec.media ?? [];
  if (version === 3) {
    zip.file('collection.anki21b', rawZstd(dbBytes));
    zip.file('collection.anki2', new Uint8Array(0));
    zip.file('meta', encodeMessage([[1, 3]]));
    const entries = media.map((m) => [
      1,
      encodeMessage([
        [1, m.name],
        [2, m.data.length],
        [3, new Uint8Array(20)],
      ]),
    ]);
    zip.file('media', rawZstd(encodeMessage(/** @type {any} */ (entries))));
    media.forEach((m, i) => zip.file(String(i), rawZstd(m.data)));
  } else {
    zip.file(version === 2 ? 'collection.anki21' : 'collection.anki2', dbBytes);
    if (version === 2) {
      zip.file('collection.anki2', new Uint8Array(0));
      zip.file('meta', encodeMessage([[1, 2]]));
    }
    zip.file('media', JSON.stringify(Object.fromEntries(media.map((m, i) => [String(i), m.name]))));
    media.forEach((m, i) => zip.file(String(i), m.data));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

/** A small deck with every interesting case. */
export function sampleSpec() {
  const T = 1_760_000_000_000; // ms, ~ Oct 2025
  return {
    crt: 1_700_000_000,
    noteTypes: [
      {
        id: 1001,
        name: 'Basic',
        stockKind: 1,
        mtime: 100,
        fields: ['Front', 'Back'],
        templates: [
          { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr id=answer>{{Back}}' },
        ],
      },
      {
        id: 1002,
        name: 'Cloze',
        kind: /** @type {'cloze'} */ ('cloze'),
        stockKind: 5,
        mtime: 100,
        fields: ['Text', 'Back Extra'],
        templates: [
          { name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>{{Back Extra}}' },
        ],
      },
    ],
    decks: [
      { id: 1, name: 'Default' },
      { id: 2001, name: 'Lang', configId: 3001 },
      { id: 2002, name: 'Lang::JP', configId: 3001 },
      { id: 2003, name: 'Filtered', filtered: true },
    ],
    deckConfigs: [
      { id: 1, name: 'Default' },
      {
        id: 3001,
        name: 'Lang preset',
        newPerDay: 15,
        reviewsPerDay: 150,
        learnSteps: [1, 10], // the revlog below graduates after the 10m step
        relearnSteps: [10],
        desiredRetention: 0.88,
      },
    ],
    notes: [
      {
        id: 5001,
        guid: 'g-new',
        mid: 1001,
        mod: 200,
        tags: ['vocab'],
        fields: ['inu [sound:dog.mp3]', 'dog <img src="dog.png">'],
      },
      {
        id: 5002,
        guid: 'g-rev',
        mid: 1001,
        mod: 200,
        tags: ['vocab', 'leech'],
        fields: ['neko', 'cat'],
      },
      { id: 5003, guid: 'g-fsrs', mid: 1001, mod: 200, tags: ['marked'], fields: ['tori', 'bird'] },
      {
        id: 5004,
        guid: 'g-cloze',
        mid: 1002,
        mod: 200,
        fields: ['{{c1::Tokyo}} is in {{c2::Japan}}', ''],
      },
    ],
    cards: [
      // new card, position 7
      { id: 6001, nid: 5001, did: 2002, type: 0, queue: 0, due: 7 },
      // review card with revlog
      {
        id: 6002,
        nid: 5002,
        did: 2002,
        type: 2,
        queue: 2,
        due: 680,
        ivl: 12,
        factor: 2500,
        reps: 3,
        lapses: 1,
      },
      // review card with FSRS memory state and no revlog, suspended
      {
        id: 6003,
        nid: 5003,
        did: 2001,
        type: 2,
        queue: -1,
        due: 700,
        ivl: 30,
        factor: 2300,
        reps: 5,
        data: JSON.stringify({
          s: 31.5,
          d: 4.2,
          dr: 0.9,
          decay: 0.1542,
          lrt: 1_760_000_000,
          cd: '{"x":1}',
          pos: 3,
        }),
      },
      // cloze card in a filtered deck (original deck 2001), SM-2 only
      {
        id: 6004,
        nid: 5004,
        did: 2003,
        odid: 2001,
        odue: 690,
        ord: 0,
        type: 2,
        queue: 2,
        due: -100000,
        ivl: 8,
        factor: 2500,
        reps: 2,
      },
      // second cloze card: new
      { id: 6005, nid: 5004, did: 2001, ord: 1, type: 0, queue: 0, due: 8 },
    ],
    revlog: [
      { id: T, cid: 6002, ease: 3, ivl: -600, lastIvl: 0, type: 0 },
      { id: T + 600_000, cid: 6002, ease: 3, ivl: 3, lastIvl: -600, type: 0 },
      { id: T + 4 * 86_400_000, cid: 6002, ease: 1, ivl: -600, lastIvl: 3, type: 1 },
      { id: T + 4 * 86_400_000 + 600_000, cid: 6002, ease: 3, ivl: 12, lastIvl: -600, type: 2 },
    ],
    media: [
      { name: 'dog.mp3', data: Uint8Array.from([1, 2, 3, 4]) },
      { name: 'dog.png', data: Uint8Array.from([137, 80, 78, 71]) },
    ],
  };
}
