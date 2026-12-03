/**
 * Confirmation and small input dialogs built on <dialog>.
 * These are the only dialogs in the app and never nest (SPEC §1).
 * Results are settled directly from button handlers; the dialog `close` event
 * (Escape key) is only a fallback, since browsers may delay it in hidden tabs.
 */
import { h } from '../dom.js';
import { strings } from '../../strings/index.js';

/**
 * @template T
 * @param {HTMLDialogElement} dlg
 * @param {(v: T) => void} resolve
 * @param {T} cancelValue
 */
function settler(dlg, resolve, cancelValue) {
  let done = false;
  /** @param {T} value */
  const settle = (value) => {
    if (done) return;
    done = true;
    if (dlg.open) dlg.close();
    dlg.remove();
    resolve(value);
  };
  dlg.addEventListener('close', () => settle(cancelValue));
  return settle;
}

/**
 * @param {string} message
 * @param {{confirmLabel?: string, danger?: boolean}} [opts]
 * @returns {Promise<boolean>}
 */
export function confirmDialog(message, opts = {}) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' });
    const settle = settler(dlg, resolve, false);
    dlg.append(
      h('p', null, message),
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { class: 'btn', onclick: () => settle(false) }, strings.common.cancel),
        h(
          'button',
          { class: `btn ${opts.danger ? 'danger' : 'primary'}`, onclick: () => settle(true) },
          opts.confirmLabel ?? strings.common.confirm,
        ),
      ),
    );
    document.body.append(dlg);
    dlg.showModal();
  });
}

/**
 * Confirmation with checkboxes (e.g. reset options). Resolves to the checked
 * states in order, or null when cancelled.
 * @param {string} message
 * @param {{options: {label: string, checked: boolean}[], confirmLabel?: string, danger?: boolean}} opts
 * @returns {Promise<boolean[] | null>}
 */
export function confirmWithOptions(message, opts) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' });
    /** @type {(v: boolean[] | null) => void} */
    const settle = settler(dlg, resolve, null);
    const boxes = opts.options.map((o) => h('input', { type: 'checkbox', checked: o.checked }));
    dlg.append(
      h('p', null, message),
      ...opts.options.map((o, i) => h('label', { class: 'check' }, boxes[i], o.label)),
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { class: 'btn', onclick: () => settle(null) }, strings.common.cancel),
        h(
          'button',
          {
            class: `btn ${opts.danger ? 'danger' : 'primary'}`,
            onclick: () => settle(boxes.map((b) => b.checked)),
          },
          opts.confirmLabel ?? strings.common.confirm,
        ),
      ),
    );
    document.body.append(dlg);
    dlg.showModal();
  });
}

/**
 * Ask for a short text value.
 * @param {string} label
 * @param {{value?: string, placeholder?: string, confirmLabel?: string}} [opts]
 * @returns {Promise<string | null>}
 */
export function promptDialog(label, opts = {}) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' });
    /** @type {(v: string | null) => void} */
    const settle = settler(dlg, resolve, null);
    const input = h('input', {
      class: 'input',
      value: opts.value ?? '',
      placeholder: opts.placeholder ?? '',
    });
    const form = h(
      'form',
      {
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          settle(input.value);
        },
      },
      h('label', { class: 'field-label' }, label, input),
      h(
        'div',
        { class: 'dialog-actions' },
        h(
          'button',
          { class: 'btn', type: 'button', onclick: () => settle(null) },
          strings.common.cancel,
        ),
        h('button', { class: 'btn primary' }, opts.confirmLabel ?? strings.common.save),
      ),
    );
    dlg.append(form);
    document.body.append(dlg);
    dlg.showModal();
    input.select();
  });
}
