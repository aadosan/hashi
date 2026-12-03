/**
 * Generate the PWA icons (SPEC §10) without extra dependencies: a small renderer
 * with 4x supersampling and a PNG encoder on top of node:zlib.
 *
 *   node scripts/make-icons.mjs
 *
 * If icon-source.png (square, ideally 1024x1024, opaque) exists in the project
 * root, the icons are scaled down from it; otherwise the built-in motif is drawn.
 *
 * Output (public/icons): icon-192.png, icon-512.png, maskable-512.png,
 * apple-touch-icon.png (180, opaque, as iOS expects). The maskable icon of a
 * full-bleed source is the image scaled into the safe zone (MASKABLE_SCALE),
 * with its edge pixels extended to the borders (sky and water continue), so
 * Android's circle crop keeps the whole picture.
 * The motif: a white card with a blue line on the app's blue.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';

const BLUE = [31, 111, 235];
const WHITE = [255, 255, 255];
const SS = 4; // supersampling factor

/** Signed distance to a rounded rectangle (negative inside). */
function roundedRect(px, py, x, y, w, h, r) {
  const cx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const cy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  const ox = Math.max(cx, 0);
  const oy = Math.max(cy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(cx, cy), 0) - r;
}

/**
 * @param {number} size
 * @param {{maskable?: boolean, opaque?: boolean}} opts
 * @returns {Uint8Array} RGBA pixels
 */
function render(size, { maskable = false, opaque = false } = {}) {
  const px = new Uint8Array(size * size * 4);
  // maskable icons are cropped to a circle-ish safe zone (inner 80%): full-bleed
  // background, content scaled down
  const bgRadius = maskable || opaque ? 0 : size * 0.22;
  const scale = maskable ? 0.72 : 1;
  const c = size / 2;
  const cardW = size * 0.58 * scale;
  const cardH = size * 0.44 * scale;
  const card = {
    x: c - cardW / 2,
    y: c - cardH / 2 - size * 0.02 * scale,
    w: cardW,
    h: cardH,
    r: size * 0.07 * scale,
  };
  const lineW = cardW * 0.46;
  const lineH = size * 0.06 * scale;
  const line = {
    x: c - lineW / 2,
    y: card.y + cardH / 2 - lineH / 2,
    w: lineW,
    h: lineH,
    r: lineH / 2,
  };
  // a second card behind, offset, for depth
  const back = {
    x: card.x + size * 0.05 * scale,
    y: card.y - size * 0.06 * scale,
    w: cardW,
    h: cardH,
    r: card.r,
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          const inBg = bgRadius === 0 || roundedRect(fx, fy, 0, 0, size, size, bgRadius) <= 0;
          if (!inBg) continue;
          let col = BLUE;
          if (roundedRect(fx, fy, back.x, back.y, back.w, back.h, back.r) <= 0)
            col = [148, 186, 245];
          if (roundedRect(fx, fy, card.x, card.y, card.w, card.h, card.r) <= 0) col = WHITE;
          if (roundedRect(fx, fy, line.x, line.y, line.w, line.h, line.r) <= 0) col = BLUE;
          r += col[0];
          g += col[1];
          b += col[2];
          a += 255;
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      if (a === 0) continue;
      px[i] = Math.round(r / (a / 255));
      px[i + 1] = Math.round(g / (a / 255));
      px[i + 2] = Math.round(b / (a / 255));
      px[i + 3] = Math.round(a / n);
    }
  }
  return px;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** @param {Uint8Array} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Uint8Array} data */
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** @param {number} size @param {Uint8Array} rgba */
function encodePng(size, rgba) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, size);
  v.setUint32(4, size);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  const raw = new Uint8Array(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  }
  const parts = [
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Decode an 8-bit, non-interlaced PNG (RGB, RGBA, gray, gray+alpha) to RGBA.
 * @param {Uint8Array} buf
 */
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => buf[i] === b)) {
    throw new Error('icon-source.png is not a PNG (JPEG/WebP renamed?). Export it as PNG.');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  /** @type {Uint8Array[]} */
  const idat = [];
  while (pos < buf.length) {
    const len = view.getUint32(pos);
    const type = new TextDecoder().decode(buf.subarray(pos + 4, pos + 8));
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const depth = data[8];
      colorType = data[9];
      if (depth !== 8 || data[12] !== 0)
        throw new Error('icon-source.png must be 8-bit and not interlaced');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG color type ${colorType} (use RGB or RGBA)`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[x] = v & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = pixels.subarray(i * channels, i * channels + channels);
    const [r, g, b, a] =
      channels === 1
        ? [s[0], s[0], s[0], 255]
        : channels === 2
          ? [s[0], s[0], s[0], s[1]]
          : channels === 3
            ? [s[0], s[1], s[2], 255]
            : s;
    rgba.set([r, g, b, a], i * 4);
  }
  return { width, height, rgba };
}

/**
 * Area-average downscale of a square RGBA image.
 * @param {{width: number, height: number, rgba: Uint8Array}} src
 * @param {number} size
 * @param {boolean} opaque  composite onto white (iOS shows transparency as black)
 */
function scale(src, size, opaque) {
  const out = new Uint8Array(size * size * 4);
  const fx = src.width / size;
  const fy = src.height / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = Math.floor(y * fy); sy < Math.min(src.height, Math.ceil((y + 1) * fy)); sy++) {
        for (let sx = Math.floor(x * fx); sx < Math.min(src.width, Math.ceil((x + 1) * fx)); sx++) {
          const i = (sy * src.width + sx) * 4;
          const al = src.rgba[i + 3];
          r += src.rgba[i] * al;
          g += src.rgba[i + 1] * al;
          b += src.rgba[i + 2] * al;
          a += al;
          n++;
        }
      }
      const o = (y * size + x) * 4;
      const alpha = n ? a / n : 0;
      const col = a ? [r / a, g / a, b / a] : [255, 255, 255];
      const k = opaque ? alpha / 255 : 1;
      out[o] = Math.round(col[0] * k + 255 * (1 - k));
      out[o + 1] = Math.round(col[1] * k + 255 * (1 - k));
      out[o + 2] = Math.round(col[2] * k + 255 * (1 - k));
      out[o + 3] = opaque ? 255 : Math.round(alpha);
    }
  }
  return out;
}

/** Share of the maskable icon the picture takes; the safe zone is a circle of 80%. */
const MASKABLE_SCALE = 0.78;

/**
 * The source scaled into the middle of a `size` icon, edge pixels extended outwards.
 * @param {{width: number, height: number, rgba: Uint8Array}} src
 * @param {number} size
 */
function maskableFrom(src, size) {
  const k = Math.round(size * MASKABLE_SCALE);
  const inner = scale(src, k, true);
  const off = Math.floor((size - k) / 2);
  const out = new Uint8Array(size * size * 4);
  const clamp = (/** @type {number} */ v) => Math.min(k - 1, Math.max(0, v));
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = (clamp(y - off) * k + clamp(x - off)) * 4;
      out.set(inner.subarray(i, i + 4), (y * size + x) * 4);
    }
  return out;
}

const SOURCE = 'icon-source.png';
const source = existsSync(SOURCE) ? decodePng(new Uint8Array(readFileSync(SOURCE))) : null;
if (source && source.width !== source.height) throw new Error(`${SOURCE} must be square`);
if (source) console.log(`Using ${SOURCE} (${source.width}x${source.height})`);

mkdirSync('public/icons', { recursive: true });
const files = [
  ['public/icons/icon-192.png', 192, {}],
  ['public/icons/icon-512.png', 512, {}],
  ['public/icons/maskable-512.png', 512, { maskable: true }],
  ['public/icons/apple-touch-icon.png', 180, { opaque: true }],
];
for (const [path, size, opts] of /** @type {[string, number, object][]} */ (files)) {
  const o = /** @type {{maskable?: boolean, opaque?: boolean}} */ (opts);
  const pixels = source
    ? o.maskable
      ? maskableFrom(source, size)
      : scale(source, size, !!o.opaque)
    : render(size, o);
  writeFileSync(path, encodePng(size, pixels));
  console.log(`${path} (${size}x${size})`);
}
