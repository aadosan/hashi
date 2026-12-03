/**
 * Step-by-step guide over the real screen: the page dims, only the element of the step stays
 * lit, and a card next to it, with a pointer, says what it is for. Steps
 * whose element is not on screen are left out. The app underneath does not
 * react to clicks or keys while the guide is open; Back / Next / Skip, ← →
 * and Esc move through it. `askChoice` puts one question on the same layer.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';

/** The app's icon, on the cards without an element (welcome, language). */
export const GUIDE_ICON = '/icons/icon-192.png';

/**
 * @typedef {object} GuideStep
 * @property {string} title
 * @property {string} body
 * @property {string | (() => Element | null)} [target]  selector (first visible match) or finder;
 *   none = the card in the middle
 */

/** @param {Element | null} el */
function visible(el) {
  if (!el || el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** @param {GuideStep} step */
export function findTarget(step) {
  if (!step.target) return null;
  if (typeof step.target === 'function') {
    const el = step.target();
    return visible(el) ? el : null;
  }
  for (const el of document.querySelectorAll(step.target)) if (visible(el)) return el;
  return null;
}

/** @type {(() => void) | null} */
let closeActive = null;

/** Whether a guide (or its question) is on screen. */
export const guideOpen = () => closeActive !== null;

/** Closes the guide on screen, if any (e.g. the screen changes). */
export function closeGuide() {
  closeActive?.();
}

/**
 * The layer: dims the page, takes every click and key outside the card.
 * @param {HTMLElement} card
 * @param {string} label
 * @param {(e: KeyboardEvent) => void} onKey  keys anywhere (the screen never gets them)
 */
function layer(card, label, onKey) {
  const spot = h('div', { class: 'guide-spot' });
  const root = h(
    'div',
    { class: 'guide guide-center', role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
    spot,
    card,
  );
  root.addEventListener('click', (e) => {
    if (!card.contains(/** @type {Node} */ (e.target))) e.stopPropagation();
  });
  /** @param {KeyboardEvent} e */
  const keys = (e) => {
    // the screen's own shortcuts (Study: Space, 1-4…) must not fire under the guide;
    // Enter / Space on the card's buttons still click them
    e.stopPropagation();
    if (!card.contains(/** @type {Node} */ (e.target))) e.preventDefault();
    onKey(e);
  };
  card.addEventListener('keydown', keys);
  /** @param {KeyboardEvent} e */
  const outside = (e) => {
    if (!card.contains(/** @type {Node} */ (e.target))) keys(e);
  };
  document.body.append(root);
  document.documentElement.classList.add('guide-on');
  window.addEventListener('keydown', outside, true);
  return {
    root,
    spot,
    remove() {
      window.removeEventListener('keydown', outside, true);
      document.documentElement.classList.remove('guide-on');
      root.remove();
    },
  };
}

/** Arrow icon of the Next / Back buttons. @param {'next' | 'back'} dir */
function arrow(dir) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'guide-arrow');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', dir === 'next' ? 'M5 12h14 M13 6l6 6-6 6' : 'M15 6l-6 6 6 6');
  svg.append(path);
  return svg;
}

/**
 * Shows the guide. Resolves when it is finished or skipped.
 * @param {(GuideStep | false)[]} all  false: a step left out on this device
 * @returns {Promise<void>}
 */
export function runGuide(all) {
  closeGuide();
  const steps = /** @type {GuideStep[]} */ (all.filter((s) => s && (!s.target || findTarget(s))));
  if (!steps.length) return Promise.resolve();
  const t = strings.guide;

  return new Promise((resolve) => {
    let index = 0;
    /** @type {Element | null} */
    let target = null;
    const card = h('div', { class: 'guide-card' });
    const caret = h('div', { class: 'guide-caret', 'aria-hidden': 'true' });
    const content = h('div', { class: 'guide-content' });
    card.append(caret, content);

    const ui = layer(card, t.label, (e) => {
      if (e.key === 'Escape') finish();
      else if (e.key === 'ArrowRight' && index < steps.length - 1) go(index + 1);
      else if (e.key === 'ArrowLeft' && index > 0) go(index - 1);
      else return;
      e.preventDefault();
    });

    const place = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 14;
      const pad = 6;
      card.style.maxWidth = `${Math.min(380, vw - 32)}px`;
      const bw = card.offsetWidth;
      const bh = card.offsetHeight;
      if (!target?.isConnected) {
        ui.root.classList.add('guide-center');
        ui.spot.removeAttribute('style');
        caret.dataset.side = 'none';
        card.style.left = `${Math.max(16, (vw - bw) / 2)}px`;
        card.style.top = `${Math.max(16, (vh - bh) / 2)}px`;
        return;
      }
      ui.root.classList.remove('guide-center');
      const r = target.getBoundingClientRect();
      const top = Math.max(4, r.top - pad);
      const left = Math.max(4, r.left - pad);
      const bottom = Math.min(vh - 4, r.bottom + pad);
      const right = Math.min(vw - 4, r.right + pad);
      Object.assign(ui.spot.style, {
        top: `${top}px`,
        left: `${left}px`,
        width: `${Math.max(0, right - left)}px`,
        height: `${Math.max(0, bottom - top)}px`,
      });
      let y;
      /** where the pointer goes: the card below the element points up */
      let side = 'none';
      if (bottom + gap + bh <= vh - 8) {
        y = bottom + gap;
        side = 'top';
      } else if (top - gap - bh >= 8) {
        y = top - gap - bh;
        side = 'bottom';
      } else y = vh - bh - 8; // a tall element: the card at the bottom, over it
      const cx = (left + right) / 2;
      const x = Math.min(Math.max(16, cx - bw / 2), Math.max(16, vw - bw - 16));
      card.style.left = `${x}px`;
      card.style.top = `${Math.min(Math.max(8, y), Math.max(8, vh - bh - 8))}px`;
      caret.dataset.side = side;
      caret.style.left = `${Math.min(Math.max(22, cx - x), bw - 22)}px`;
    };
    const onMove = () => requestAnimationFrame(place);

    /** @param {number} i */
    const go = (i) => {
      index = Math.max(0, Math.min(steps.length - 1, i));
      target = findTarget(steps[index]);
      if (target) {
        const tall = target.getBoundingClientRect().height > window.innerHeight * 0.45;
        target.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'instant' });
      }
      render();
      place();
      requestAnimationFrame(place);
    };

    const render = () => {
      const step = steps[index];
      const first = index === 0;
      const last = index === steps.length - 1;
      const next = h(
        'button',
        {
          type: 'button',
          class: 'btn primary guide-next',
          onclick: () => (last ? finish() : go(index + 1)),
        },
        first && steps.length > 1 ? t.start : last ? t.finish : t.next,
        !last && arrow('next'),
      );
      // through h(): replaceChildren would print a false child as text
      mount(
        content,
        !target && h('img', { class: 'guide-icon', src: GUIDE_ICON, alt: '' }),
        h(
          'div',
          { class: 'guide-head' },
          h('span', { class: 'guide-step' }, t.counter(index + 1, steps.length)),
          !last && h('button', { type: 'button', class: 'guide-skip', onclick: finish }, t.skip),
        ),
        h('h2', { class: 'guide-title' }, step.title),
        h('p', { class: 'guide-body' }, step.body),
        h(
          'div',
          { class: 'guide-foot' },
          steps.length > 1 &&
            h(
              'div',
              { class: 'guide-dots', 'aria-hidden': 'true' },
              steps.map((_, i) =>
                h('span', { class: i === index ? 'is-on' : i < index ? 'is-done' : '' }),
              ),
            ),
          !first &&
            h(
              'button',
              {
                type: 'button',
                class: 'guide-back',
                'aria-label': t.back,
                title: t.back,
                onclick: () => go(index - 1),
              },
              arrow('back'),
            ),
          next,
        ),
      );
      next.focus({ preventScroll: true });
    };

    function finish() {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
      ui.remove();
      closeActive = null;
      resolve();
    }

    closeActive = finish;
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    go(0);
  });
}

/**
 * @template {string} T
 * @typedef {object} ChoiceOptions
 * @property {{value: T, label: string, hint?: string}[]} options
 * @property {T} current
 * @property {(value: T) => {title: string, body: string, confirm: string}} text
 *   the card's texts for the option picked (the interface language: they switch at once)
 */

/**
 * One question on the guide's layer, answered by picking an option and
 * confirming (the interface language before the first guide). Resolves with
 * the value.
 * @template {string} T
 * @param {ChoiceOptions<T>} o
 * @returns {Promise<T>}
 */
export function askChoice(o) {
  closeGuide();
  return new Promise((resolve) => {
    let picked = o.current;
    const title = h('h2', { class: 'guide-title', id: 'guide-choice-title' });
    const body = h('p', { class: 'guide-body' });
    const confirm = h('button', { type: 'button', class: 'btn primary wide guide-next' });
    confirm.addEventListener('click', () => done(picked));
    const options = o.options.map((opt) =>
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          class: 'choice-option',
          'data-value': opt.value,
          onclick: () => pick(opt.value),
        },
        h(
          'span',
          { class: 'choice-text' },
          h('span', { class: 'choice-label' }, opt.label),
          opt.hint && h('span', { class: 'choice-hint' }, opt.hint),
        ),
        h('span', { class: 'choice-check', 'aria-hidden': 'true' }),
      ),
    );
    const card = h(
      'div',
      { class: 'guide-card choice-card' },
      h(
        'div',
        { class: 'guide-content' },
        h('img', { class: 'guide-icon', src: GUIDE_ICON, alt: '' }),
        title,
        body,
        h(
          'div',
          { class: 'choice-list', role: 'radiogroup', 'aria-labelledby': 'guide-choice-title' },
          options,
        ),
        confirm,
      ),
    );

    const ui = layer(card, '', (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = o.options.findIndex((x) => x.value === picked);
      const next = (i + step + o.options.length) % o.options.length;
      pick(o.options[next].value);
      options[next].focus();
    });
    ui.root.classList.add('guide-choice');
    ui.root.setAttribute('aria-labelledby', 'guide-choice-title');

    const place = () => {
      card.style.maxWidth = `${Math.min(380, window.innerWidth - 32)}px`;
      card.style.left = `${Math.max(16, (window.innerWidth - card.offsetWidth) / 2)}px`;
      card.style.top = `${Math.max(16, (window.innerHeight - card.offsetHeight) / 2)}px`;
    };

    /** @param {T} value */
    function pick(value) {
      picked = value;
      for (const b of options) {
        const on = b.dataset.value === value;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      const text = o.text(value);
      title.textContent = text.title;
      body.textContent = text.body;
      confirm.textContent = text.confirm;
      place();
    }

    /** @param {T} value */
    function done(value) {
      window.removeEventListener('resize', place);
      ui.remove();
      closeActive = null;
      resolve(value);
    }

    closeActive = () => done(o.current);
    window.addEventListener('resize', place);
    pick(o.current);
    confirm.focus({ preventScroll: true });
  });
}
