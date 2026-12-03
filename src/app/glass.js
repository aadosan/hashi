/**
 * Liquid Glass level (styles/glass.css): per device in `pref:glass`, 0 (solid)
 * to 100 (clear glass), applied as --liquid (0..1) on the root element. A press
 * on a glass button lights it from the touch point: the pointer position goes
 * into --px / --py and the button gets .lg-pressed while it is held (iOS Safari
 * applies :active only with a touch listener, and late).
 */
import { readPref, writePref } from '../ui/dom.js';
import { initRefraction, setRefractionLevel } from './glass-refract.js';

export const GLASS_DEFAULT = 75;
const PRESSABLE = '.btn, .icon-btn, .ai-toggle, .speak-btn, .speak-again, .chip, .nav a';

/** The stored level, 0..100. */
export function glassLevel() {
  const v = Number(readPref('glass', GLASS_DEFAULT));
  return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : GLASS_DEFAULT;
}

/** Show a level (live, while the slider moves). @param {number} level 0..100 */
export function applyGlass(level) {
  document.documentElement.style.setProperty('--liquid', String(level / 100));
  setRefractionLevel(level / 100);
}

/** Keep a level and show it. @param {number} level 0..100 */
export function saveGlass(level) {
  writePref('glass', level);
  applyGlass(level);
}

let watching = false;

/** Apply the stored level and light pressed buttons from the touch point. */
export function initGlass() {
  applyGlass(glassLevel());
  initRefraction();
  if (watching) return;
  watching = true;
  /** @type {Element | null} */
  let pressed = null;
  const release = () => {
    pressed?.classList.remove('lg-pressed');
    pressed = null;
  };
  document.addEventListener(
    'pointerdown',
    (e) => {
      const el = /** @type {Element | null} */ (e.target)?.closest?.(PRESSABLE) ?? null;
      if (!(el instanceof HTMLElement) || /** @type {HTMLButtonElement} */ (el).disabled) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--px', `${((e.clientX - r.left) / r.width) * 100}%`);
      el.style.setProperty('--py', `${((e.clientY - r.top) / r.height) * 100}%`);
      release();
      pressed = el;
      el.classList.add('lg-pressed');
    },
    { passive: true },
  );
  for (const type of ['pointerup', 'pointercancel', 'dragstart'])
    document.addEventListener(type, release, { passive: true });
  // iOS Safari needs a touch listener for :active
  document.addEventListener('touchstart', () => {}, { passive: true });
  followPointer();
}

/**
 * With a mouse or trackpad: a soft light on the glass under the pointer
 * (macOS 26 / visionOS hover). The pointer position in the hovered control
 * goes into --mx / --my (styles/glass.css draws the light), once per frame.
 */
function followPointer() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  /** @type {PointerEvent | null} */
  let last = null;
  let queued = false;
  const update = () => {
    queued = false;
    const e = last;
    if (!e) return;
    const el = /** @type {Element | null} */ (e.target)?.closest?.(PRESSABLE) ?? null;
    if (!(el instanceof HTMLElement)) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  };
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      last = e;
      if (!queued) {
        queued = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true },
  );
}
