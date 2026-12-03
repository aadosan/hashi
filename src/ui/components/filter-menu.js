/**
 * Filter chips with a dropdown panel (Library). Each chip is a button that shows its
 * facet and selection ("Tag", "Tag: verbs", "Tag: 3"); it opens a panel under the
 * toolbar with checkboxes (several values; the caller ORs them) or single-choice rows,
 * an optional search box and counts. Changes apply at once. The panel is not a dialog:
 * it closes on Done, Escape, a second tap on its chip or a tap outside.
 * One panel per host; chips can be re-rendered while it is open.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';

/**
 * @typedef {object} FilterOption
 * @property {string} value
 * @property {string} label
 * @property {number} [count]
 * @property {number} [depth]  indent level (child tags)
 */

/**
 * @typedef {object} FilterSpec
 * @property {string} id
 * @property {string} label
 * @property {FilterOption[]} options
 * @property {string[]} selected
 * @property {boolean} [single]      one value at most
 * @property {boolean} [searchable]
 * @property {(selected: string[]) => void} onChange
 */

/**
 * @param {HTMLElement} host  positioned container the panel opens in (the toolbar)
 */
export function createFilterMenu(host) {
  const t = strings.library;
  /** @type {HTMLElement | null} */
  let panel = null;
  /** @type {string | null} */
  let openId = null;

  const chipOf = (/** @type {string} */ id) =>
    /** @type {HTMLElement | null} */ (host.querySelector(`[data-filter="${CSS.escape(id)}"]`));

  function close(focusChip = false) {
    if (!panel) return;
    panel.remove();
    panel = null;
    const id = openId;
    openId = null;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey);
    const chip = id ? chipOf(id) : null;
    chip?.setAttribute('aria-expanded', 'false');
    if (focusChip) chip?.focus();
  }

  /** @param {PointerEvent} e */
  function onOutside(e) {
    const target = /** @type {Node} */ (e.target);
    if (panel?.contains(target)) return;
    // a tap on the open chip toggles it in its own click handler
    if (openId && chipOf(openId)?.contains(target)) return;
    close();
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    }
  }

  /** @param {FilterSpec} spec @param {HTMLElement} chip */
  function open(spec, chip) {
    close();
    openId = spec.id;
    let selected = new Set(spec.selected);
    const search =
      spec.searchable &&
      /** @type {HTMLInputElement} */ (
        h('input', {
          class: 'input filter-search',
          type: 'search',
          placeholder: t.filterSearch,
          'aria-label': t.filterSearch,
        })
      );
    const empty = h('p', { class: 'muted small filter-empty', hidden: true }, t.filterNoMatch);
    const list = h('div', { class: 'filter-options', role: 'group', 'aria-label': spec.label });
    /** @type {{option: FilterOption, row: HTMLElement, input: HTMLInputElement}[]} */
    const rows = spec.options.map((option) => {
      const input = /** @type {HTMLInputElement} */ (
        h('input', {
          type: spec.single ? 'radio' : 'checkbox',
          name: `filter-${spec.id}`,
          checked: selected.has(option.value),
          onchange: () => {
            if (spec.single) selected = input.checked ? new Set([option.value]) : new Set();
            else if (input.checked) selected.add(option.value);
            else selected.delete(option.value);
            spec.onChange([...selected]);
          },
        })
      );
      const row = h(
        'label',
        {
          class: 'filter-option',
          style: option.depth ? `padding-left: ${10 + option.depth * 14}px` : null,
        },
        input,
        h('span', { class: 'filter-option-label' }, option.label),
        option.count !== undefined && h('span', { class: 'filter-count' }, String(option.count)),
      );
      return { option, row, input };
    });
    mount(
      list,
      rows.map((r) => r.row),
    );
    if (search)
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        let shown = 0;
        for (const r of rows) {
          const hit = !q || r.option.label.toLowerCase().includes(q);
          r.row.hidden = !hit;
          if (hit) shown++;
        }
        empty.hidden = shown > 0;
      });

    panel = h(
      'div',
      { class: 'filter-panel', 'data-panel': spec.id },
      search,
      list,
      empty,
      h(
        'div',
        { class: 'filter-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small',
            onclick: () => {
              selected = new Set();
              for (const r of rows) r.input.checked = false;
              spec.onChange([]);
            },
          },
          t.filterClear,
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn-small primary', onclick: () => close(true) },
          t.filterDone,
        ),
      ),
    );
    host.append(panel);
    place(chip);
    chip.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey);
    (search || rows.find((r) => r.input.checked)?.input || rows[0]?.input)?.focus({
      preventScroll: true,
    });
  }

  /** Under its chip, kept inside the host; full width on narrow screens (CSS). */
  function place(/** @type {HTMLElement} */ chip) {
    if (!panel) return;
    const hostBox = host.getBoundingClientRect();
    const chipBox = chip.getBoundingClientRect();
    panel.style.top = `${chipBox.bottom - hostBox.top + 6}px`;
    // stay above the bottom navigation on phones (--nav-space, 0 on wide screens)
    panel.style.maxHeight = `min(460px, calc(100dvh - ${Math.round(chipBox.bottom + 18)}px - var(--nav-space, 0px)))`;
    const width = panel.offsetWidth;
    const left = Math.max(8, Math.min(chipBox.left - hostBox.left, hostBox.width - width - 8));
    panel.style.left = `${left}px`;
  }

  /**
   * The chip button for a facet; call again on every render.
   * @param {FilterSpec} spec
   */
  function chip(spec) {
    const n = spec.selected.length;
    const first = n === 1 ? spec.options.find((o) => o.value === spec.selected[0]) : undefined;
    const text =
      n === 0 ? spec.label : `${spec.label}: ${first ? first.label : n === 1 ? '1' : String(n)}`;
    const button = h(
      'button',
      {
        type: 'button',
        class: `chip filter-chip ${n ? 'active' : ''}`,
        'data-filter': spec.id,
        'aria-haspopup': 'true',
        'aria-expanded': String(openId === spec.id),
        title: text,
        onclick: () => (openId === spec.id ? close() : open(spec, button)),
      },
      h('span', { class: 'filter-chip-text' }, text),
      h('span', { class: 'filter-chip-caret', 'aria-hidden': 'true' }, '▾'),
    );
    return button;
  }

  return { chip, close, isOpen: () => openId !== null };
}
