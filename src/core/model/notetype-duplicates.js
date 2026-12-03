/**
 * Unused copies of identical note types. They appeared when a device started
 * before its first sync finished and created the stock note types again, with new
 * ids, next to the ones already on the server.
 */

/** @typedef {import('./types.js').NoteType} NoteType */

/**
 * Everything the user can see or edit in a note type, apart from its id.
 * @param {NoteType} nt
 */
function contentKey(nt) {
  return JSON.stringify([
    nt.name,
    nt.kind,
    nt.fields.map((f) => f.name),
    nt.templates.map((t) => [t.name, t.qfmt, t.afmt]),
    nt.css,
  ]);
}

/**
 * Ids of note types to delete: within each group of identical note types, every
 * unused one goes, except the oldest when none of the group is used.
 * @param {NoteType[]} noteTypes
 * @param {Set<number>} usedIds  note types that have notes
 * @returns {number[]}
 */
export function duplicateNoteTypeIds(noteTypes, usedIds) {
  /** @type {Map<string, NoteType[]>} */
  const groups = new Map();
  for (const nt of noteTypes) {
    const key = contentKey(nt);
    groups.set(key, [...(groups.get(key) ?? []), nt]);
  }
  /** @type {number[]} */
  const out = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const unused = group.filter((nt) => !usedIds.has(nt.id)).sort((a, b) => a.id - b.id);
    const keep = unused.length === group.length ? 1 : 0;
    out.push(...unused.slice(keep).map((nt) => nt.id));
  }
  return out;
}
