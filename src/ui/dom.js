/**
 * Tiny DOM helpers for vanilla UI code.
 */

/**
 * @typedef {Record<string, any>} Props
 * Props: `class`, `style` (object or string), `dataset`, `on<event>` handlers,
 * boolean attributes, anything else as attribute or property.
 */

/**
 * Create an element.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Props | null} [props]
 * @param {...(Node | string | number | null | undefined | false | (Node | string | null | undefined | false)[])} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function')
      el.addEventListener(key.slice(2).toLowerCase(), value);
    // `value` must be a property: the attribute does not set a <textarea>'s content
    else if (key in el && (typeof value !== 'string' || key === 'value'))
      /** @type {any} */ (el)[key] = value;
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

/**
 * @param {Element} el
 * @param {any[]} children
 */
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
}

/**
 * Replace an element's children.
 * @param {Element} el
 * @param {...any} children
 */
export function mount(el, ...children) {
  el.replaceChildren();
  append(el, children);
}

/**
 * Debounce a function.
 * @template {(...args: any[]) => void} F
 * @param {F} fn
 * @param {number} ms
 * @returns {F}
 */
export function debounce(fn, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return /** @type {F} */ (
    (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    }
  );
}

/**
 * Let a vertical mouse wheel scroll a horizontally overflowing row (filter chips on a
 * narrow desktop window). Horizontal gestures (trackpad, Shift+wheel) stay native, and at
 * either end of the row the wheel scrolls the page again.
 * @param {HTMLElement} el
 */
export function wheelScrollsX(el) {
  el.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      // deltaMode 1 = lines, 2 = pages
      const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
      const delta = e.deltaY * step;
      if ((delta < 0 && el.scrollLeft <= 0) || (delta > 0 && el.scrollLeft >= max - 1)) return;
      e.preventDefault();
      el.scrollLeft = Math.max(0, Math.min(max, el.scrollLeft + delta));
    },
    { passive: false },
  );
}

/**
 * Read a per-viewer UI preference (never essential state).
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {T}
 */
export function readPref(key, fallback) {
  try {
    const v = localStorage.getItem(`pref:${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 */
export function writePref(key, value) {
  try {
    localStorage.setItem(`pref:${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode); preference is not kept
  }
}

/**
 * Whether a key press belongs to an IME (Japanese kana -> kanji): the Enter that
 * accepts a conversion must not submit. Safari (macOS, iOS) sends that keydown
 * after compositionend with isComposing false but keyCode 229; some keyboards
 * send a plain Enter right after compositionend, so a few ms after it count too.
 * @param {KeyboardEvent} e
 */
export function isImeKey(e) {
  return e.isComposing || e.keyCode === 229 || performance.now() - lastCompositionEnd < 60;
}
let lastCompositionEnd = -Infinity;
if (typeof document !== 'undefined')
  document.addEventListener(
    'compositionend',
    () => {
      lastCompositionEnd = performance.now();
    },
    true,
  );
