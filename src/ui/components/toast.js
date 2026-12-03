/**
 * Toast notifications with an optional action (e.g. Undo).
 * One toast at a time; a new one replaces the previous. A tap or click anywhere
 * outside the toast closes it and still reaches its target, so a toast never
 * blocks the buttons under it.
 */
import { h } from '../dom.js';

/** @type {HTMLElement | null} */
let region = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;

function ensureRegion() {
  if (!region) {
    const r = h('div', { class: 'toast-region', role: 'status', 'aria-live': 'polite' });
    document.body.append(r);
    // capture phase: runs before the target's own handlers and does not stop them
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (r.firstChild && !r.contains(/** @type {Node} */ (e.target))) {
          clearTimeout(timer);
          r.replaceChildren();
        }
      },
      true,
    );
    region = r;
  }
  return region;
}

/**
 * @param {string} message
 * @param {{actionLabel?: string, onAction?: () => void, timeout?: number, kind?: 'info' | 'error'}} [opts]
 */
export function toast(message, opts = {}) {
  const r = ensureRegion();
  clearTimeout(timer);
  const close = () => r.replaceChildren();
  const el = h(
    'div',
    { class: `toast ${opts.kind === 'error' ? 'toast-error' : ''}` },
    h('span', null, message),
    opts.actionLabel &&
      h(
        'button',
        {
          class: 'btn btn-text',
          onclick: () => {
            close();
            opts.onAction?.();
          },
        },
        opts.actionLabel,
      ),
  );
  r.replaceChildren(el);
  timer = setTimeout(close, opts.timeout ?? (opts.actionLabel ? 7000 : 3500));
}

/**
 * Show an error toast for an exception.
 * @param {unknown} e
 */
export function toastError(e) {
  console.error(e);
  toast(e instanceof Error ? e.message : String(e), { kind: 'error' });
}
