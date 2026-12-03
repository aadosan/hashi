/**
 * Library (SPEC §6): one list of notes, rows expand to their cards.
 * Plain-text search with an optional Anki syntax subset, filter chips,
 * sortable columns, bulk actions with undo, and a card info panel.
 */
import { h, mount, debounce, readPref, writePref, wheelScrollsX } from '../dom.js';
import { strings } from '../../strings/index.js';
import { parseSearch } from '../../core/search/parse.js';
import { compileClauses, cardStateName } from '../../core/search/match.js';
import { cardKindLabel } from '../../core/model/builtin-notetypes.js';
import { PRODUCTION_DELAY_DAYS } from '../../core/ai/placement.js';
import { htmlToTextLine } from '../../core/text/html.js';
import { clockAt, realTime } from '../../core/sched/clock.js';
import { dayNumber, dayStart, DEFAULT_ROLLOVER_HOUR } from '../../core/sched/day.js';
import { waitingUntil } from '../../core/sched/queue.js';
import { retrievability } from '../../core/sched/fsrs.js';
import { formatDate, formatDateTime, formatDays, formatInterval } from '../format.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog, confirmWithOptions, promptDialog } from '../components/confirm.js';
import { newPlaces } from '../../core/sched/new-place.js';
import { createFilterMenu } from '../components/filter-menu.js';

const t = strings.library;
const PAGE = 100;

/** @typedef {import('../../core/model/types.js').Card} Card */
/** @typedef {import('../../core/model/types.js').Note} Note */
/** @typedef {import('../../core/search/parse.js').Clause} Clause */

/**
 * The Library view while a note opened from it is edited: back from the editor
 * returns to the same search, filters, open notes and scroll. Kept in memory
 * only, so another tab or closing the app starts fresh.
 * @type {{state: object, expanded: number[], scrollY: number} | null}
 */
let kept = null;

/** Forget the kept view (the editor was left for another screen). */
export function forgetLibraryView() {
  kept = null;
}

/** @param {import('../../app/context.js').AppContext} app */
export function libraryScreen(app) {
  const section = h(
    'section',
    { class: 'screen library' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  build(app, section).catch(toastError);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 */
async function build(app, section) {
  const { col } = app;
  /** @type {Awaited<ReturnType<typeof col.snapshot>>} */
  let snap;
  /** @type {import('../../services/settings.js').Settings} */
  let settings;
  /** @type {Map<number, Card[]>} */
  let cardsByNote = new Map();

  const restored = kept;
  kept = null;
  const state = {
    query: '',
    // filter chips: values within a chip are ORed, chips are ANDed
    decks: /** @type {number[]} */ ([]),
    noteTypes: /** @type {number[]} */ ([]),
    tags: /** @type {string[]} */ ([]),
    states: /** @type {string[]} */ ([]),
    flags: /** @type {number[]} */ ([]),
    added: 0,
    dueToday: false,
    sort: readPref('library.sort', { col: 'created', dir: -1 }),
    limit: PAGE,
    ...restored?.state,
  };
  /** @type {Set<number>} */
  const selected = new Set();
  /** @type {Set<number>} */
  const expanded = new Set(restored?.expanded ?? []);
  /** @type {number | null} */
  let infoCard = null;

  async function reload() {
    [snap, settings] = await Promise.all([col.snapshot(), col.getSettings()]);
    cardById = cardMap();
    places = newPlaces(snap.cards);
    cardsByNote = new Map();
    for (const c of snap.cards) {
      const list = cardsByNote.get(c.noteId);
      if (list) list.push(c);
      else cardsByNote.set(c.noteId, [c]);
    }
    const noteIds = new Set(snap.notes.map((n) => n.id));
    for (const id of [...selected]) if (!noteIds.has(id)) selected.delete(id);
    render();
  }

  // ----- controls -----
  const searchInput = h('input', {
    class: 'input search',
    type: 'search',
    value: state.query,
    placeholder: t.search,
    'aria-label': t.search,
  });
  searchInput.addEventListener(
    'input',
    debounce(() => {
      state.query = searchInput.value;
      state.limit = PAGE;
      render();
    }, 200),
  );
  const chipsBox = h('div', { class: 'chips' });
  wheelScrollsX(chipsBox);
  const toolbar = h('div', { class: 'library-toolbar' }, searchInput, chipsBox);
  const filterMenu = createFilterMenu(toolbar);
  const errorsBox = h('p', { class: 'warning small', hidden: true });
  const bulkBar = h('div', { class: 'bulk-bar', hidden: true });
  const tableBox = h('div', { class: 'table-box' });
  const countEl = h('span', { class: 'muted small' });

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title), countEl),
    // search and filters stay in reach while the list scrolls
    toolbar,
    errorsBox,
    bulkBar,
    tableBox,
  );

  /**
   * Tags with their parents ("a::b" also offers "a"), each with the number of notes
   * that have it or a child of it (tag: matches children).
   * @returns {import('../components/filter-menu.js').FilterOption[]}
   */
  function tagOptions() {
    /** @type {Map<string, {label: string, count: number}>} */
    const all = new Map();
    for (const note of snap.notes) {
      /** @type {Set<string>} */
      const seen = new Set();
      for (const tag of note.tags) {
        const parts = tag.split('::');
        for (let i = 1; i <= parts.length; i++) {
          const name = parts.slice(0, i).join('::');
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          const e = all.get(key);
          if (e) e.count++;
          else all.set(key, { label: name, count: 1 });
        }
      }
    }
    return [...all.values()]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ label, count }) => ({
        value: label,
        label,
        count,
        depth: label.split('::').length - 1,
      }));
  }

  /** Decks with the number of notes that have a card in them or in a subdeck (deck: includes subdecks). */
  function deckOptions() {
    const nameById = new Map(snap.decks.map((d) => [d.id, d.name.toLowerCase()]));
    /** @type {Map<string, Set<number>>} lower-case deck name -> note ids */
    const notesIn = new Map();
    for (const c of snap.cards) {
      const parts = (nameById.get(c.deckId) ?? '').split('::');
      for (let i = 1; i <= parts.length; i++) {
        const name = parts.slice(0, i).join('::');
        const set = notesIn.get(name);
        if (set) set.add(c.noteId);
        else notesIn.set(name, new Set([c.noteId]));
      }
    }
    return [...snap.decks]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({
        value: String(d.id),
        label: d.name,
        count: notesIn.get(d.name.toLowerCase())?.size ?? 0,
        depth: d.name.split('::').length - 1,
      }));
  }

  function renderChips() {
    const update = () => {
      state.limit = PAGE;
      render();
    };
    const nums = (/** @type {string[]} */ v) => v.map(Number);
    const strs = (/** @type {number[]} */ v) => v.map(String);
    /** @type {Map<number, number>} */
    const notesPerType = new Map();
    for (const n of snap.notes)
      notesPerType.set(n.noteTypeId, (notesPerType.get(n.noteTypeId) ?? 0) + 1);
    mount(
      chipsBox,
      filterMenu.chip({
        id: 'deck',
        label: t.chipDeck,
        options: deckOptions(),
        selected: strs(state.decks),
        searchable: true,
        onChange: (v) => {
          state.decks = nums(v);
          update();
        },
      }),
      filterMenu.chip({
        id: 'kind',
        label: t.chipKind,
        options: [...snap.noteTypes]
          .map((nt) => ({
            value: String(nt.id),
            label: cardKindLabel(nt),
            count: notesPerType.get(nt.id) ?? 0,
          }))
          .filter((o) => o.count > 0 || state.noteTypes.includes(Number(o.value)))
          .sort((a, b) => a.label.localeCompare(b.label)),
        selected: strs(state.noteTypes),
        searchable: snap.noteTypes.length > 8,
        onChange: (v) => {
          state.noteTypes = nums(v);
          update();
        },
      }),
      filterMenu.chip({
        id: 'tag',
        label: t.chipTag,
        options: tagOptions(),
        selected: state.tags,
        searchable: true,
        onChange: (v) => {
          state.tags = v;
          update();
        },
      }),
      filterMenu.chip({
        id: 'state',
        label: t.chipState,
        options: Object.entries(t.states).map(([value, label]) => ({ value, label })),
        selected: state.states,
        onChange: (v) => {
          state.states = v;
          update();
        },
      }),
      filterMenu.chip({
        id: 'flag',
        label: t.chipFlag,
        options: strings.study.flags.slice(1).map((label, i) => ({ value: String(i + 1), label })),
        selected: strs(state.flags),
        onChange: (v) => {
          state.flags = nums(v);
          update();
        },
      }),
      filterMenu.chip({
        id: 'added',
        label: t.chipAdded,
        options: t.addedOptions.map((n) => ({ value: String(n), label: t.addedLabel(n) })),
        selected: state.added ? [String(state.added)] : [],
        single: true,
        onChange: (v) => {
          state.added = v.length ? Number(v[0]) : 0;
          update();
        },
      }),
      h(
        'button',
        {
          type: 'button',
          class: `chip ${state.dueToday ? 'active' : ''}`,
          'aria-pressed': String(state.dueToday),
          onclick: () => {
            state.dueToday = !state.dueToday;
            update();
          },
        },
        t.chipDueToday,
      ),
      filtersActive() &&
        h(
          'button',
          {
            type: 'button',
            class: 'chip chip-clear',
            onclick: () => {
              filterMenu.close();
              Object.assign(state, {
                decks: [],
                noteTypes: [],
                tags: [],
                states: [],
                flags: [],
                added: 0,
                dueToday: false,
              });
              update();
            },
          },
          `✕ ${t.clearFilters}`,
        ),
    );
  }

  const filtersActive = () =>
    state.decks.length > 0 ||
    state.noteTypes.length > 0 ||
    state.tags.length > 0 ||
    state.states.length > 0 ||
    state.flags.length > 0 ||
    state.added > 0 ||
    state.dueToday;

  /** @returns {Clause[]} */
  function chipClauses() {
    /** @type {Clause[]} */
    const out = [];
    /** @param {import('../../core/search/parse.js').Term[]} terms */
    const any = (terms) => {
      if (terms.length) out.push({ term: { kind: 'or', terms }, negated: false });
    };
    const deckName = new Map(snap.decks.map((d) => [d.id, d.name]));
    any(
      state.decks
        .filter((id) => deckName.has(id))
        .map((id) => ({ kind: 'deck', value: /** @type {string} */ (deckName.get(id)) })),
    );
    any(state.tags.map((value) => ({ kind: 'tag', value })));
    any(state.states.map((value) => /** @type {any} */ ({ kind: 'is', value })));
    any(state.flags.map((value) => ({ kind: 'flag', value })));
    if (state.added) out.push({ term: { kind: 'added', value: state.added }, negated: false });
    if (state.dueToday) out.push({ term: { kind: 'is', value: 'due' }, negated: false });
    return out;
  }

  // ----- rows -----
  const deckNames = () => new Map(snap.decks.map((d) => [d.id, d.name]));
  const ntById = () => new Map(snap.noteTypes.map((n) => [n.id, n]));

  function render() {
    renderChips();
    const nowReal = col.now();
    const clock = clockAt(nowReal, settings.freezePeriods);
    const today = dayNumber(clock.study);
    const parsed = parseSearch(state.query);
    errorsBox.hidden = parsed.errors.length === 0;
    errorsBox.textContent = parsed.errors.join('; ');
    const names = deckNames();
    const nts = ntById();
    const match = compileClauses([...parsed.clauses, ...chipClauses()], {
      deckNames: names,
      noteTypes: nts,
      clock,
      cardsById: cardById.size === snap.cards.length ? cardById : (cardById = cardMap()),
      freezePeriods: settings.freezePeriods,
    });

    const noteTypeFilter = state.noteTypes.length ? new Set(state.noteTypes) : null;
    /** @type {{note: Note, cards: Card[], sortText: string}[]} */
    const rows = [];
    for (const note of snap.notes) {
      const cards = cardsByNote.get(note.id) ?? [];
      if (noteTypeFilter && !noteTypeFilter.has(note.noteTypeId)) continue;
      if (!cards.some((c) => match(note, c))) continue;
      const nt = nts.get(note.noteTypeId);
      rows.push({ note, cards, sortText: htmlToTextLine(note.fields[nt?.sortField ?? 0] ?? '') });
    }

    /**
     * Due order: studied cards by due time, then new cards by their place in their
     * deck's new-card queue (the "New · 50" label), suspended cards last.
     * @param {Card[]} cards
     */
    const nextDue = (cards) => {
      const active = cards.filter((c) => !c.suspended);
      const studied = active.filter((c) => c.state !== 0);
      if (studied.length) return Math.min(...studied.map((c) => c.due));
      // after every due time (study ms ~1.8e12)
      return active.length
        ? 1e15 + Math.min(...active.map((c) => places.get(c.id) ?? 0))
        : Infinity;
    };
    const key = {
      sort: (/** @type {typeof rows[0]} */ r) => r.sortText.toLowerCase(),
      deck: (/** @type {typeof rows[0]} */ r) => names.get(r.cards[0]?.deckId) ?? '',
      kind: (/** @type {typeof rows[0]} */ r) =>
        cardKindLabel(/** @type {any} */ (nts.get(r.note.noteTypeId))),
      tags: (/** @type {typeof rows[0]} */ r) => r.note.tags.join(' ').toLowerCase(),
      due: (/** @type {typeof rows[0]} */ r) => nextDue(r.cards),
      created: (/** @type {typeof rows[0]} */ r) => r.note.id,
      modified: (/** @type {typeof rows[0]} */ r) => r.note.updatedAt,
    }[/** @type {'sort'} */ (state.sort.col)];
    rows.sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * state.sort.dir;
    });

    countEl.textContent = t.results(rows.length);
    resultIds = rows.map((r) => r.note.id);
    renderBulk();

    if (snap.notes.length === 0) {
      mount(
        tableBox,
        h(
          'div',
          { class: 'empty-state' },
          h('p', null, t.emptyCollection),
          h('a', { class: 'btn primary', href: '/add', 'data-link': true }, strings.nav.add),
        ),
      );
      return;
    }
    if (rows.length === 0) {
      mount(tableBox, h('p', { class: 'muted' }, t.empty));
      return;
    }

    /** @param {string} id @param {string} label @param {string} [cls] */
    const th = (id, label, cls = '') =>
      h(
        'th',
        {
          class: cls,
          'aria-sort':
            state.sort.col === id ? (state.sort.dir > 0 ? 'ascending' : 'descending') : 'none',
        },
        h(
          'button',
          {
            class: 'th-btn',
            onclick: () => {
              state.sort = { col: id, dir: state.sort.col === id ? -state.sort.dir : 1 };
              writePref('library.sort', state.sort);
              render();
            },
          },
          label,
          state.sort.col === id ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : '',
        ),
      );

    const visible = rows.slice(0, state.limit);
    const allSelected = visible.every((r) => selected.has(r.note.id));
    const table = h(
      'table',
      { class: 'notes-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h(
            'th',
            { class: 'col-check' },
            h('input', {
              type: 'checkbox',
              'aria-label': t.selectAll,
              checked: allSelected,
              onchange: () => {
                for (const r of visible)
                  allSelected ? selected.delete(r.note.id) : selected.add(r.note.id);
                render();
              },
            }),
          ),
          th('sort', t.colSort),
          th('deck', t.colDeck, 'col-deck'),
          th('kind', t.colKind, 'col-kind'),
          th('tags', t.colTags, 'col-tags'),
          th('due', t.colDue, 'col-due'),
          th('created', t.colCreated, 'col-created'),
          th('modified', t.colModified, 'col-modified'),
        ),
      ),
      h(
        'tbody',
        null,
        visible.map((r) => noteRows(r, names, nts, today, clock.study, nowReal)),
      ),
    );
    mount(
      tableBox,
      table,
      rows.length > state.limit &&
        h(
          'button',
          {
            class: 'btn',
            onclick: () => {
              state.limit += PAGE;
              render();
            },
          },
          `${strings.common.showMore} (${rows.length - state.limit})`,
        ),
    );
  }

  /**
   * Real date for a study-clock due time (accounts for freezes).
   * @param {number} studyMs
   * @param {number} nowReal
   */
  const dueReal = (studyMs, nowReal) => realTime(studyMs, settings.freezePeriods, nowReal);

  /**
   * @param {Card} c
   * @param {number} today
   * @param {number} nowReal
   */
  const dueLabel = (c, today, nowReal) => {
    if (c.suspended) return t.stateNames.suspended;
    const wait = waitLabel(c, today, nowReal);
    if (wait) return wait;
    if (c.state === 0) return t.newPlace(places.get(c.id) ?? 0);
    return formatDate(dueReal(c.due, nowReal));
  };

  /**
   * The due label; for a new card a button that changes its place in the deck's queue.
   * @param {Card} c
   * @param {number} today
   * @param {number} nowReal
   */
  const dueCell = (c, today, nowReal) => {
    const label = dueLabel(c, today, nowReal);
    if (c.state !== 0 || c.suspended || !places.has(c.id) || waitLabel(c, today, nowReal))
      return label;
    return h(
      'button',
      {
        class: 'btn-text due-place',
        title: t.placeEdit,
        onclick: () => changePlace([c.id], places.get(c.id) ?? 1),
      },
      label,
    );
  };

  /**
   * Ask for a new place in the deck's new-card queue and move the cards there.
   * @param {number[]} cardIds
   * @param {number} current
   */
  const changePlace = async (cardIds, current) => {
    const v = await promptDialog(t.placePrompt, {
      value: String(current),
      confirmLabel: t.placeEdit,
    });
    if (v === null) return;
    const place = Number(v.trim());
    if (!Number.isInteger(place) || place < 1) return toastError(new Error(t.placeInvalid));
    try {
      await col.moveNewCards(cardIds, place);
      await reload();
      toast(t.placeChanged(place), {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          await reload();
        },
      });
    } catch (e) {
      toastError(e);
    }
  };

  /** place of each new card in its deck's new-card queue (1 = next) */
  /** @type {Map<number, number>} */
  let places = new Map();
  /** @type {Map<number, Card>} */
  let cardById = new Map();
  const cardMap = () => new Map(snap.cards.map((x) => [x.id, x]));
  /**
   * "Waits until 4 Nov" / "Waits for its pair" for a card held back (waitFor).
   * @param {Card} c
   * @param {number} today
   * @param {number} nowReal
   */
  const waitLabel = (c, today, nowReal) => {
    if (!c.waitFor) return null;
    if (cardById.size !== snap.cards.length) cardById = cardMap();
    const w = waitingUntil(c, cardById, settings.freezePeriods, today, DEFAULT_ROLLOVER_HOUR);
    if (!w) return null;
    if ('pending' in w) return t.waitsForPair(c.waitFor.days);
    return t.waitsUntil(formatDate(dueReal(dayStart(w.day), nowReal)));
  };

  /** @param {Card} c */
  const changeWait = async (c) => {
    const v = await promptDialog(t.waitPrompt, {
      value: String(c.waitFor?.days ?? PRODUCTION_DELAY_DAYS),
    });
    if (v === null) return;
    const days = Math.floor(Number(v));
    if (!Number.isFinite(days) || days < 0) return toastError(new Error(t.waitInvalid));
    try {
      await col.setWaitDays([c.id], days);
      await reload();
      toast(days ? t.waitChanged(days) : t.waitRemoved, {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          await reload();
        },
      });
    } catch (e) {
      toastError(e);
    }
  };

  /**
   * @param {{note: Note, cards: Card[], sortText: string}} r
   * @param {Map<number, string>} names
   * @param {Map<number, import('../../core/model/types.js').NoteType>} nts
   * @param {number} today
   * @param {number} study
   * @param {number} nowReal
   */
  function noteRows(r, names, nts, today, study, nowReal) {
    const { note, cards } = r;
    const nt = nts.get(note.noteTypeId);
    const deckSet = new Set(cards.map((c) => names.get(c.deckId)));
    const isOpen = expanded.has(note.id);
    const dueCards = cards
      .filter((c) => !c.suspended && c.state !== 0)
      .sort((a, b) => a.due - b.due);
    const first = dueCards[0] ?? cards[0];
    const row = h(
      'tr',
      {
        class: `note-row ${selected.has(note.id) ? 'selected' : ''} ${isOpen ? 'open' : ''}`,
        onclick: (/** @type {MouseEvent} */ e) => {
          if (/** @type {HTMLElement} */ (e.target).closest('input, a, button')) return;
          isOpen ? expanded.delete(note.id) : expanded.add(note.id);
          render();
        },
        ondblclick: () => app.navigate(`/edit/${note.id}`),
      },
      h(
        'td',
        { class: 'col-check' },
        h('input', {
          type: 'checkbox',
          'aria-label': t.select,
          checked: selected.has(note.id),
          onchange: () => {
            selected.has(note.id) ? selected.delete(note.id) : selected.add(note.id);
            render();
          },
        }),
      ),
      h(
        'td',
        { class: 'col-sort' },
        h('span', { class: 'twisty-inline' }, isOpen ? '▾ ' : '▸ '),
        r.sortText || '—',
        h(
          'a',
          {
            class: 'edit-link',
            href: `/edit/${note.id}`,
            'data-link': true,
            'aria-label': strings.common.edit,
          },
          '✎',
        ),
      ),
      h(
        'td',
        { class: 'col-deck' },
        deckSet.size > 1 ? `(${deckSet.size})` : ([...deckSet][0] ?? ''),
      ),
      h('td', { class: 'col-kind' }, nt ? cardKindLabel(nt) : ''),
      h('td', { class: 'col-tags' }, note.tags.join(' ')),
      h('td', { class: 'col-due' }, first ? dueCell(first, today, nowReal) : ''),
      h('td', { class: 'col-created' }, formatDate(note.id)),
      h('td', { class: 'col-modified' }, formatDate(note.updatedAt || note.mod * 1000)),
    );
    if (!isOpen) return row;
    const cardsRow = h(
      'tr',
      { class: 'cards-row' },
      h(
        'td',
        { colspan: '8' },
        h(
          'table',
          { class: 'cards-table' },
          h(
            'tbody',
            null,
            [...cards]
              .sort((a, b) => a.ord - b.ord)
              .map((c) => [
                h(
                  'tr',
                  null,
                  h(
                    'td',
                    null,
                    nt?.kind === 'cloze'
                      ? `Cloze ${c.ord + 1}`
                      : (nt?.templates[c.ord]?.name ?? `Card ${c.ord + 1}`),
                  ),
                  h('td', null, names.get(c.deckId) ?? ''),
                  h('td', null, t.stateNames[/** @type {'new'} */ (cardStateName(c, today))]),
                  h('td', null, dueCell(c, today, nowReal)),
                  h('td', null, c.state === 2 ? formatDays(c.scheduledDays) : ''),
                  h(
                    'td',
                    null,
                    c.flag
                      ? h(
                          'span',
                          { class: `flag-dot flag-${c.flag}`, title: strings.study.flags[c.flag] },
                          '⚑',
                        )
                      : '',
                  ),
                  h(
                    'td',
                    null,
                    c.waitFor &&
                      c.state === 0 &&
                      h(
                        'button',
                        { class: 'btn btn-small', onclick: () => changeWait(c) },
                        t.changeWait,
                      ),
                  ),
                  h(
                    'td',
                    null,
                    h(
                      'button',
                      {
                        class: 'btn btn-small',
                        onclick: () => {
                          infoCard = infoCard === c.id ? null : c.id;
                          render();
                        },
                      },
                      t.cardInfo,
                    ),
                  ),
                ),
                infoCard === c.id &&
                  h('tr', null, h('td', { colspan: '8' }, cardInfo(c, study, nowReal))),
              ]),
          ),
        ),
      ),
    );
    return [row, cardsRow];
  }

  /**
   * @param {Card} c
   * @param {number} study
   * @param {number} nowReal
   */
  function cardInfo(c, study, nowReal) {
    const cfgId = snap.decks.find((d) => d.id === c.deckId)?.configId ?? 1;
    const cfg = snap.configs.find((x) => x.id === cfgId) ?? snap.configs[0];
    const reviews = c.revlog.filter((e) => e.rating > 0);
    const r = c.state === 0 ? null : retrievability(c, study, cfg);
    /** @param {string} k @param {string | number} v */
    const dl = (k, v) => [h('dt', null, k), h('dd', null, String(v))];
    const ivl = (/** @type {number} */ x) => (x < 0 ? formatInterval(-x * 1000) : formatDays(x));
    return h(
      'div',
      { class: 'card-info' },
      h(
        'dl',
        null,
        dl(t.info.added, formatDate(c.id)),
        reviews.length > 0 && dl(t.info.firstReview, formatDate(reviews[0].t)),
        reviews.length > 0 &&
          dl(t.info.latestReview, formatDate(/** @type {any} */ (reviews.at(-1)).t)),
        c.state !== 0 && dl(t.info.due, formatDate(dueReal(c.due, nowReal))),
        c.state === 2 && dl(t.info.interval, formatDays(c.scheduledDays)),
        dl(t.info.reviews, reviews.length),
        dl(t.info.lapses, c.lapses),
        c.state !== 0 && dl(t.info.stability, formatDays(c.stability)),
        c.state !== 0 && dl(t.info.difficulty, `${Math.round(((c.difficulty - 1) / 9) * 100)}%`),
        r !== null && dl(t.info.retrievability, `${Math.round(r * 100)}%`),
      ),
      h('h3', { class: 'small-heading' }, t.info.history),
      c.revlog.length === 0
        ? h('p', { class: 'muted small' }, t.info.noHistory)
        : h(
            'table',
            { class: 'history' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, t.info.date),
                h('th', null, t.info.type),
                h('th', null, t.info.rating),
                h('th', null, t.info.interval),
                h('th', null, t.info.time),
              ),
            ),
            h(
              'tbody',
              null,
              [...c.revlog]
                .reverse()
                .map((e) =>
                  h(
                    'tr',
                    null,
                    h('td', null, formatDateTime(e.t)),
                    h('td', null, t.info.types[e.type]),
                    h('td', { class: `rating-${e.rating}` }, t.info.ratings[e.rating]),
                    h('td', null, e.rating ? ivl(e.ivl) : ''),
                    h('td', null, e.duration ? `${Math.round(e.duration / 1000)}s` : ''),
                  ),
                ),
            ),
          ),
    );
  }

  // ----- bulk actions -----
  /** Note ids of every search result, also the ones past the shown page. */
  /** @type {number[]} */
  let resultIds = [];
  function renderBulk() {
    bulkBar.hidden = selected.size === 0;
    if (selected.size === 0) return;
    const noteIds = [...selected];
    const selectedCards = noteIds.flatMap((id) => cardsByNote.get(id) ?? []);
    const cardIds = selectedCards.map((c) => c.id);
    /** @param {string} label @param {() => Promise<void>} fn */
    const run = async (label, fn) => {
      try {
        await fn();
        await reload();
        toast(t.applied(label, label === strings.common.delete ? noteIds.length : cardIds.length), {
          actionLabel: strings.common.undo,
          onAction: async () => {
            await col.undo.undo();
            await reload();
          },
        });
      } catch (e) {
        toastError(e);
      }
    };
    const decks = [...snap.decks].sort((a, b) => a.name.localeCompare(b.name));
    mount(
      bulkBar,
      h('span', { class: 'bulk-count' }, t.selected(selected.size)),
      // the list shows a page at a time; this reaches the results not shown yet
      resultIds.some((id) => !selected.has(id)) &&
        h(
          'button',
          {
            class: 'btn btn-small',
            onclick: () => {
              for (const id of resultIds) selected.add(id);
              render();
            },
          },
          t.selectAllResults(resultIds.length),
        ),
      h(
        'select',
        {
          class: 'input input-small',
          'aria-label': t.moveTo,
          onchange: (/** @type {Event} */ e) => {
            const v = Number(/** @type {HTMLSelectElement} */ (e.target).value);
            if (v) run(t.moveTo, () => col.moveCards(cardIds, v));
          },
        },
        h('option', { value: '' }, t.moveTo),
        decks.map((d) => h('option', { value: String(d.id) }, d.name)),
      ),
      h(
        'button',
        {
          class: 'btn btn-small',
          onclick: async () => {
            const v = await promptDialog(t.addTags, { placeholder: t.tagsPrompt });
            if (v) run(t.addTags, () => col.changeTags(noteIds, v.split(/\s+/), []));
          },
        },
        t.addTags,
      ),
      h(
        'button',
        {
          class: 'btn btn-small',
          onclick: async () => {
            const v = await promptDialog(t.removeTags, { placeholder: t.tagsPrompt });
            if (v) run(t.removeTags, () => col.changeTags(noteIds, [], v.split(/\s+/)));
          },
        },
        t.removeTags,
      ),
      h(
        'button',
        {
          class: 'btn btn-small',
          onclick: () => run(t.suspend, () => col.setSuspended(cardIds, true)),
        },
        t.suspend,
      ),
      h(
        'button',
        {
          class: 'btn btn-small',
          onclick: () => run(t.unsuspend, () => col.setSuspended(cardIds, false)),
        },
        t.unsuspend,
      ),
      h(
        'select',
        {
          class: 'input input-small',
          'aria-label': t.flag,
          onchange: (/** @type {Event} */ e) => {
            const v = /** @type {HTMLSelectElement} */ (e.target).value;
            if (v !== '') run(t.flag, () => col.setFlag(cardIds, /** @type {0} */ (Number(v))));
          },
        },
        h('option', { value: '' }, t.flag),
        strings.study.flags.map((name, i) => h('option', { value: String(i) }, name)),
      ),
      h(
        'button',
        {
          class: 'btn btn-small',
          onclick: async () => {
            const choice = await confirmWithOptions(t.resetConfirm(cardIds.length), {
              options: [
                { label: t.resetRestorePosition, checked: readPref('resetRestorePosition', true) },
                { label: t.resetCounts, checked: readPref('resetCounts', false) },
              ],
              confirmLabel: t.reset,
              danger: true,
            });
            if (!choice) return;
            const [restorePosition, resetCounts] = choice;
            // remembered like Anki's RestorePositionBrowser / ResetCountsBrowser
            writePref('resetRestorePosition', restorePosition);
            writePref('resetCounts', resetCounts);
            run(t.reset, () => col.resetCards(cardIds, { restorePosition, resetCounts }));
          },
        },
        t.reset,
      ),
      selectedCards.some((c) => places.has(c.id)) &&
        h(
          'button',
          {
            class: 'btn btn-small',
            onclick: () =>
              changePlace(
                cardIds,
                Math.min(...selectedCards.map((c) => places.get(c.id) ?? Infinity)),
              ),
          },
          t.placeEdit,
        ),
      h(
        'button',
        {
          class: 'btn btn-small danger-outline',
          title: 'Ctrl+Delete',
          onclick: () => deleteSelected(),
        },
        strings.common.delete,
      ),
      h(
        'button',
        {
          class: 'btn btn-text btn-small',
          onclick: () => {
            selected.clear();
            render();
          },
        },
        strings.common.close,
      ),
    );
  }

  /** Delete the selected notes (button or Ctrl+Delete), with confirmation and undo. */
  async function deleteSelected() {
    if (selected.size === 0) return;
    const noteIds = [...selected];
    const ok = await confirmDialog(t.deleteConfirm(noteIds.length), {
      confirmLabel: strings.common.delete,
      danger: true,
    });
    if (!ok) return;
    try {
      await col.deleteNotes(noteIds);
      selected.clear();
      await reload();
      toast(t.applied(strings.common.delete, noteIds.length), {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          await reload();
        },
      });
    } catch (e) {
      toastError(e);
    }
  }

  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if (!(e.ctrlKey || e.metaKey) || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
    // text fields keep Ctrl+Delete for deleting words; checkboxes do not count
    const textField = 'input:not([type="checkbox"]), textarea, [contenteditable="true"]';
    if (e.target instanceof Element && e.target.closest(textField)) return;
    e.preventDefault();
    deleteSelected();
  };
  document.addEventListener('keydown', onKey);
  section.addEventListener('screen:leave', () => {
    document.removeEventListener('keydown', onKey);
    filterMenu.close();
    // the router has already moved on: keep the view only for editing a note
    kept = location.pathname.startsWith('/edit/')
      ? { state: { ...state }, expanded: [...expanded], scrollY: window.scrollY }
      : null;
  });

  await reload();
  if (restored) window.scrollTo(0, restored.scrollY);
  else searchInput.focus();
}
