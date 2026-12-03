/**
 * Real refraction for the glass (styles/glass.css), where the browser can do it:
 * `backdrop-filter: url(#svg-filter)` with an feDisplacementMap bends what is
 * behind a glass element near its rim, like a lens, the middle stays straight.
 * Chromium (Chrome, Edge on Windows / macOS) supports it; WebKit (Safari, every
 * iOS browser) and Firefox drop such a backdrop filter, so they keep the CSS
 * blur (WebKit bug 245510). `?refract=1` / `?refract=0` force it on or off on
 * a device (pref `glass.refract`), to try new Safari versions.
 *
 * Each glass element gets a filter for its size and corner radius: a displacement
 * map drawn on a canvas (red = x, green = y, 128 = no shift) whose vectors point
 * inwards in a band along the rim and fade to zero towards the middle, then the
 * blur and saturation of the CSS glass. The strength follows --liquid.
 */
import { readPref, writePref } from '../ui/dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Glass elements that refract (the floating ones; see glass.css). */
const TARGETS = [
  '.nav',
  '.rating-buttons',
  '.answer-bar > .btn',
  '.toast:not(.toast-error)',
  '.save-bar',
  '.library .bulk-bar',
  '.ai-toggle',
  '.speak-btn',
  '.speak-again',
].join(', ');

/** Whether this browser renders SVG filters in backdrop-filter. */
export function canRefract() {
  const forced = readPref('glass.refract', null);
  if (typeof forced === 'boolean') return forced;
  const ua = navigator.userAgent;
  // iOS browsers are WebKit whatever their name; Firefox dropped it in 120
  if (/iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS|Firefox\//.test(ua)) return false;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return false; // iPadOS
  return /Chrome\/|Chromium\//.test(ua) && CSS.supports('backdrop-filter', 'url(#a)');
}

/** `?refract=1|0` in the address keeps the choice on this device. */
function readOverride() {
  const v = new URLSearchParams(location.search).get('refract');
  if (v === '1' || v === '0') writePref('glass.refract', v === '1');
  if (v === 'auto') writePref('glass.refract', null);
}

/**
 * Displacement map of a rounded rectangle as a PNG data URL.
 * @param {number} w @param {number} h @param {number} r  corner radius (css px)
 * @param {number} band  width of the refracting rim
 */
function displacementMap(w, h, r, band) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const img = ctx.createImageData(w, h);
  const rr = Math.min(r, w / 2, h / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // signed distance to the rounded rectangle edge (positive inside) and
      // the outward normal, from the nearest point of the inner rectangle
      const px = x + 0.5 - w / 2;
      const py = y + 0.5 - h / 2;
      const qx = Math.abs(px) - (w / 2 - rr);
      const qy = Math.abs(py) - (h / 2 - rr);
      let nx = 0;
      let ny = 0;
      let dist;
      if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy) || 1;
        dist = rr - len;
        nx = (qx / len) * Math.sign(px);
        ny = (qy / len) * Math.sign(py);
      } else if (qx > qy) {
        dist = rr - qx;
        nx = Math.sign(px);
      } else {
        dist = rr - qy;
        ny = Math.sign(py);
      }
      // strongest at the rim, a smooth falloff to nothing at `band` inside
      const t = Math.max(0, Math.min(1, 1 - dist / band));
      const k = t * t * (3 - 2 * t);
      const i = (y * w + x) * 4;
      // sample from further inside: the rim shows the content pulled outwards
      img.data[i] = 128 - nx * k * 127;
      img.data[i + 1] = 128 - ny * k * 127;
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

/** @type {SVGSVGElement | null} */
let defs = null;
/** filters by size key @type {Map<string, SVGFilterElement>} */
const filters = new Map();
let level = 0.75;

/** The filter for a size, created once. @param {number} w @param {number} h @param {number} r */
function filterFor(w, h, r) {
  const key = `${w}x${h}r${r}`;
  const found = filters.get(key);
  if (found) return found.id;
  if (!defs) {
    defs = /** @type {SVGSVGElement} */ (document.createElementNS(SVG_NS, 'svg'));
    defs.setAttribute('aria-hidden', 'true');
    defs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    document.body.append(defs);
  }
  const band = Math.min(h / 2, Math.max(10, r * 0.9), 28);
  const f = /** @type {SVGFilterElement} */ (document.createElementNS(SVG_NS, 'filter'));
  f.id = `lg-refract-${filters.size}`;
  for (const [k, v] of Object.entries({
    x: '0',
    y: '0',
    width: String(w),
    height: String(h),
    filterUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  }))
    f.setAttribute(k, v);
  f.innerHTML = `
    <feImage href="${displacementMap(w, h, r, band)}" x="0" y="0" width="${w}" height="${h}" result="map"/>
    <feGaussianBlur in="SourceGraphic" stdDeviation="1" result="soft"/>
    <feDisplacementMap in="soft" in2="map" xChannelSelector="R" yChannelSelector="G" data-band="${band}"/>
    <feGaussianBlur data-blur="1"/>
    <feColorMatrix type="saturate" data-sat="1"/>`;
  defs.append(f);
  filters.set(key, f);
  tune(f);
  return f.id;
}

/** Strength, blur and saturation of a filter for the current level. @param {SVGFilterElement} f */
function tune(f) {
  const map = f.querySelector('feDisplacementMap');
  const band = Number(map?.getAttribute('data-band') ?? 20);
  map?.setAttribute('scale', String(Math.round(band * (0.3 + 1.1 * level))));
  f.querySelector('[data-blur]')?.setAttribute('stdDeviation', String((4 + 12 * level) / 2));
  f.querySelector('[data-sat]')?.setAttribute('values', String(1.2 + 0.8 * level));
}

/** Give an element the filter for its current size. @param {HTMLElement} el */
function apply(el) {
  const rect = el.getBoundingClientRect();
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  if (w < 8 || h < 8) return;
  const r = Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
  const value = `url(#${filterFor(w, h, Math.min(r, h / 2))})`;
  if (el.style.backdropFilter !== value) {
    el.style.backdropFilter = value;
    el.style.setProperty('-webkit-backdrop-filter', value);
  }
}

let started = false;

/** Start refracting where the browser can; follows new elements and sizes. */
export function initRefraction() {
  readOverride();
  if (started || !canRefract()) return;
  started = true;
  document.documentElement.classList.add('lg-refract');
  const sizes = new ResizeObserver((entries) => {
    for (const e of entries) apply(/** @type {HTMLElement} */ (e.target));
  });
  const seen = new WeakSet();
  let queued = false;
  const scan = () => {
    queued = false;
    for (const el of document.querySelectorAll(TARGETS)) {
      if (seen.has(el)) continue;
      seen.add(el);
      sizes.observe(el);
      apply(/** @type {HTMLElement} */ (el));
    }
  };
  new MutationObserver(() => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(scan);
    }
  }).observe(document.body, { childList: true, subtree: true });
  scan();
}

/** New --liquid level (0..1): retune every filter. @param {number} l */
export function setRefractionLevel(l) {
  level = l;
  for (const f of filters.values()) tune(f);
}
