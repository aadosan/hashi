/**
 * Deck list (SPEC §1, §3): tree with new / learning / due counts, inline deck
 * creation, a link to the deck options, rename, delete with
 * undo, and the frozen / catch-up banner.
 */
import { h, mount, readPref, writePref } from '../dom.js';
import { strings } from '../../strings/index.js';
import { buildDeckTree, baseName } from '../../core/model/decks.js';
import { deckCounts } from '../../core/sched/queue.js';
import { clockAt } from '../../core/sched/clock.js';
import { inCatchUp } from '../../core/sched/freeze.js';
import { DEFAULT_DECK_ID } from '../../core/model/defaults.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog, promptDialog } from '../components/confirm.js';
import { freezeBanner } from '../components/freeze-banner.js';
import { recoveryBanner } from '../components/recovery-banner.js';
import { createStudyDeck } from '../../services/language-setup.js';

const t = strings.decks;

/** @param {import('../../app/context.js').AppContext} app */
export function decksScreen(app) {
  const section = h(
    'section',
    { class: 'screen decks' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  const render = () => load(app, section, render).catch(toastError);
  render();
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {() => void} rerender
 */
async function load(app, section, rerender) {
  const { col } = app;
  const [snap, settings, info, recovery] = await Promise.all([
    col.snapshot(),
    col.getSettings(),
    col.freezeInfo(),
    col.recoveryInfo(),
  ]);
  const tree = buildDeckTree(snap.decks);
  const configById = new Map(snap.configs.map((c) => [c.id, c]));
  const nowReal = col.now();
  const counts = deckCounts({
    cards: snap.cards,
    tree,
    configFor: (id) =>
      /** @type {any} */ (configById.get(tree.byId.get(id)?.configId ?? 1) ?? configById.get(1)),
    clock: clockAt(nowReal, settings.freezePeriods),
    periods: settings.freezePeriods,
    catchUp: inCatchUp(settings.freezePeriods, nowReal, settings.catchUpDays),
    recovery: recovery.active && { reviewsLeft: recovery.active.left },
  });

  /** @type {Set<number>} */
  const collapsed = new Set(readPref('collapsedDecks', []));
  const list = h('div', { class: 'deck-list', role: 'tree' });

  const renderList = () => {
    /** @type {HTMLElement[]} */
    const rows = [];
    /** @param {number} id @param {number} depth */
    const walk = (id, depth) => {
      const deck = /** @type {import('../../core/model/types.js').Deck} */ (tree.byId.get(id));
      const kids = tree.children.get(id) ?? [];
      // hide an empty Default deck when other decks exist, like Anki
      const c = counts.get(id) ?? { new: 0, learn: 0, review: 0 };
      if (
        id === DEFAULT_DECK_ID &&
        kids.length === 0 &&
        snap.decks.length > 1 &&
        !snap.cards.some((x) => x.deckId === id)
      )
        return;
      rows.push(deckRow(deck, depth, kids.length > 0, c));
      if (!collapsed.has(id)) for (const k of kids) walk(k, depth + 1);
    };
    for (const r of tree.roots) walk(r, 0);
    mount(list, rows);
  };

  /**
   * @param {import('../../core/model/types.js').Deck} deck
   * @param {number} depth
   * @param {boolean} hasKids
   * @param {{new: number, learn: number, review: number}} c
   */
  const deckRow = (deck, depth, hasKids, c) =>
    h(
      'div',
      { class: 'deck-row', role: 'treeitem', style: { paddingLeft: `${depth * 18 + 4}px` } },
      hasKids
        ? h(
            'button',
            {
              class: 'icon-btn twisty',
              'aria-label': collapsed.has(deck.id) ? 'Expand' : 'Collapse',
              onclick: () => {
                if (collapsed.has(deck.id)) collapsed.delete(deck.id);
                else collapsed.add(deck.id);
                writePref('collapsedDecks', [...collapsed]);
                renderList();
              },
            },
            collapsed.has(deck.id) ? '▸' : '▾',
          )
        : h('span', { class: 'twisty-space' }),
      h(
        'a',
        { class: 'deck-name', href: `/study/${deck.id}`, 'data-link': true },
        baseName(deck.name),
      ),
      h(
        'span',
        { class: 'deck-counts' },
        h('span', { class: `count new ${c.new ? '' : 'zero'}`, title: t.countsNew }, c.new),
        h('span', { class: `count learn ${c.learn ? '' : 'zero'}`, title: t.countsLearn }, c.learn),
        h('span', { class: `count due ${c.review ? '' : 'zero'}`, title: t.countsDue }, c.review),
      ),
      h(
        'details',
        { class: 'row-menu' },
        h('summary', { class: 'icon-btn', 'aria-label': strings.common.more }, '⋯'),
        h(
          'div',
          { class: 'menu' },
          h(
            'button',
            { onclick: () => app.navigate(`/options/${deck.id}`) },
            strings.common.options,
          ),
          h('button', { onclick: () => rename(deck) }, strings.common.rename),
          h('button', { onclick: () => app.navigate(`/export/${deck.id}`) }, strings.common.export),
          deck.id !== DEFAULT_DECK_ID &&
            h(
              'button',
              { class: 'danger-text', onclick: () => remove(deck) },
              strings.common.delete,
            ),
        ),
      ),
    );

  /** @param {import('../../core/model/types.js').Deck} deck */
  const rename = async (deck) => {
    const name = await promptDialog(strings.common.rename, { value: deck.name });
    if (name === null) return;
    try {
      await col.renameDeck(deck.id, name);
      rerender();
    } catch (e) {
      toastError(e);
    }
  };

  /** @param {import('../../core/model/types.js').Deck} deck */
  const remove = async (deck) => {
    const cardsIn = snap.cards.filter((c) => {
      const d = tree.byId.get(c.deckId);
      return d && (d.name === deck.name || d.name.startsWith(`${deck.name}::`));
    }).length;
    if (
      !(await confirmDialog(t.deleteConfirm(deck.name, cardsIn), {
        confirmLabel: strings.common.delete,
        danger: true,
      }))
    )
      return;
    try {
      const res = await col.deleteDeck(deck.id);
      rerender();
      toast(t.deleted(res.cards), {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          rerender();
        },
      });
    } catch (e) {
      toastError(e);
    }
  };

  const nameInput = h('input', {
    class: 'input',
    placeholder: t.newDeckPlaceholder,
    'aria-label': t.createDeck,
  });
  const createForm = h(
    'form',
    {
      class: 'inline-form',
      onsubmit: async (/** @type {Event} */ e) => {
        e.preventDefault();
        if (!nameInput.value.trim()) return nameInput.focus();
        try {
          await createStudyDeck(col, nameInput.value);
          rerender();
        } catch (err) {
          toastError(err);
        }
      },
    },
    nameInput,
    h('button', { class: 'btn' }, t.createDeck),
  );
  const importBtn = h('a', { class: 'btn', href: '/import', 'data-link': true }, t.importApkg);

  const empty = snap.cards.length === 0;
  mount(
    section,
    freezeBanner(app, info, rerender),
    recoveryBanner(app, recovery, rerender),
    h(
      'div',
      { class: 'screen-header' },
      h('h1', null, t.title),
      h(
        'div',
        { class: 'header-actions' },
        h('a', { class: 'btn', href: '/stats', 'data-link': true }, strings.stats.open),
        h('a', { class: 'btn', href: '/presets', 'data-link': true }, strings.presets.title),
        importBtn,
      ),
    ),
    empty &&
      h(
        'div',
        { class: 'empty-state' },
        h('h2', null, t.emptyTitle),
        h('p', { class: 'muted' }, t.emptyBody),
        h(
          'div',
          { class: 'actions' },
          h('a', { class: 'btn', href: '/import', 'data-link': true }, t.importApkg),
          h('a', { class: 'btn primary', href: '/add', 'data-link': true }, strings.nav.add),
        ),
      ),
    !empty && list,
    createForm,
  );
  if (!empty) renderList();
}
