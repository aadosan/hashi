/**
 * Grouped settings rows (iOS / Material settings pattern): a section title
 * above an inset card, one row per setting with the label and a short hint on
 * the left and the control on the right, and an optional footnote below.
 */
import { h } from '../dom.js';

/**
 * @param {string | null} title
 * @param {any[]} rows
 * @param {{footer?: string | Node | false, class?: string}} [o]
 */
export function listGroup(title, rows, o = {}) {
  return h(
    'section',
    { class: `list-group ${o.class ?? ''}` },
    title && h('h2', { class: 'group-title' }, title),
    h('div', { class: 'group-card' }, rows),
    o.footer && h('p', { class: 'group-footer' }, o.footer),
  );
}

/**
 * One setting. `stacked` puts the control under the text (wide controls).
 * @param {{label: string, hint?: string | false, control?: any, stacked?: boolean, id?: string}} o
 */
export function row({ label, hint, control, stacked, id }) {
  const labelEl = id
    ? h('label', { class: 'row-label', for: id }, label)
    : h('span', { class: 'row-label' }, label);
  return h(
    'div',
    { class: `row ${stacked ? 'stacked' : ''}` },
    h('div', { class: 'row-text' }, labelEl, hint && h('span', { class: 'row-hint' }, hint)),
    control && h('div', { class: 'row-control' }, control),
  );
}

/**
 * A row whose whole area toggles a switch (the label wraps the input).
 * @param {{label: string, hint?: string | false, checked: boolean, name?: string, disabled?: boolean, onChange?: (v: boolean) => void}} o
 */
export function switchRow({ label, hint, checked, name, disabled, onChange }) {
  return h(
    'label',
    { class: 'row switch-row' },
    h(
      'span',
      { class: 'row-text' },
      h('span', { class: 'row-label' }, label),
      hint && h('span', { class: 'row-hint' }, hint),
    ),
    h('input', {
      type: 'checkbox',
      class: 'switch',
      role: 'switch',
      name,
      checked,
      disabled,
      onchange:
        onChange &&
        ((/** @type {Event} */ e) => onChange(/** @type {HTMLInputElement} */ (e.target).checked)),
    }),
  );
}

/**
 * A row that navigates or acts, with a chevron.
 * @param {{label: string, hint?: string, href?: string, onClick?: () => void, danger?: boolean}} o
 */
export function linkRow({ label, hint, href, onClick, danger }) {
  const body = [
    h(
      'span',
      { class: 'row-text' },
      h('span', { class: 'row-label' }, label),
      hint && h('span', { class: 'row-hint' }, hint),
    ),
    h('span', { class: 'row-chevron', 'aria-hidden': 'true' }, '›'),
  ];
  return href
    ? h('a', { class: `row link-row ${danger ? 'danger' : ''}`, href, 'data-link': true }, body)
    : h(
        'button',
        { type: 'button', class: `row link-row ${danger ? 'danger' : ''}`, onclick: onClick },
        body,
      );
}

let segmentSeq = 0;

/**
 * Segmented control for a few exclusive choices (radio buttons underneath).
 * @param {{label: string, options: [string, string][], value: string, name?: string, onChange?: (v: string) => void}} o
 */
export function segmented({ label, options, value, name, onChange }) {
  const group = name ?? `seg-${++segmentSeq}`;
  return h(
    'div',
    { class: 'segmented', role: 'radiogroup', 'aria-label': label },
    options.map(([v, text]) =>
      h(
        'label',
        { class: 'segment' },
        h('input', {
          type: 'radio',
          name: group,
          value: v,
          checked: v === value,
          onchange: onChange && (() => onChange(v)),
        }),
        h('span', null, text),
      ),
    ),
  );
}

/**
 * Compact right-aligned number input for a row.
 * @param {{value: number, label: string, name?: string, min?: number, max?: number, step?: number, id?: string, onSave?: (v: number) => void}} o
 */
export function numberInput({ value, label, name, min, max, step, id, onSave }) {
  return h('input', {
    class: 'input row-input',
    type: 'number',
    inputmode: step !== undefined && step < 1 ? 'decimal' : 'numeric',
    value: String(value),
    'aria-label': label,
    id,
    name,
    min,
    max,
    step,
    onchange:
      onSave &&
      ((/** @type {Event} */ e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        if (input.checkValidity()) onSave(Number(input.value));
        else input.reportValidity();
      }),
  });
}
