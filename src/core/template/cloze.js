/**
 * Cloze parsing and rendering.
 * Behavior follows rslib/src/cloze.rs (tokenize, parse_text_with_clozes, reveal_cloze,
 * reveal_cloze_text_only, extract_cloze_for_typing). MathJax-aware tokenizing and image
 * occlusion are out of scope for v1.
 */
import { escapeAttr } from '../text/html.js';

/**
 * @typedef {{type: 'text', text: string}} TextNode
 * @typedef {{type: 'cloze', ordinals: number[], nodes: ClozeNode[], hint: string | null}} Cloze
 * @typedef {TextNode | Cloze} ClozeNode
 */

const OPEN_RE = /^\{\{c([\d,]+)::/;
const MAX_NESTING = 10;

/**
 * @param {string} text
 * @returns {Generator<{kind: 'open', ordinals: number[]} | {kind: 'close'} | {kind: 'text', text: string}>}
 */
function* tokenize(text) {
  let pos = 0;
  let textStart = 0;
  /** @param {number} at */
  const openAt = (at) => {
    const m = OPEN_RE.exec(text.slice(at, at + 64));
    if (!m) return null;
    const ordinals = [...new Set(m[1].split(',').filter(Boolean).map(Number))].sort(
      (a, b) => a - b,
    );
    return ordinals.length ? { ordinals, length: m[0].length } : null;
  };
  while (pos < text.length) {
    const open = openAt(pos);
    if (open || text.startsWith('}}', pos)) {
      if (pos > textStart) yield { kind: 'text', text: text.slice(textStart, pos) };
      if (open) {
        yield { kind: 'open', ordinals: open.ordinals };
        pos += open.length;
      } else {
        yield { kind: 'close' };
        pos += 2;
      }
      textStart = pos;
    } else {
      pos++;
    }
  }
  if (pos > textStart) yield { kind: 'text', text: text.slice(textStart) };
}

/**
 * Parse field text into text and (possibly nested) cloze nodes.
 * @param {string} text
 * @returns {ClozeNode[]}
 */
export function parseClozes(text) {
  /** @type {Cloze[]} */
  const open = [];
  /** @type {ClozeNode[]} */
  const output = [];
  for (const tok of tokenize(text)) {
    if (tok.kind === 'open') {
      if (open.length < MAX_NESTING)
        open.push({ type: 'cloze', ordinals: tok.ordinals, nodes: [], hint: null });
    } else if (tok.kind === 'text') {
      const current = open[open.length - 1];
      if (current) {
        let t = tok.text;
        const sep = t.indexOf('::');
        if (sep !== -1) {
          current.hint = t.slice(sep + 2);
          t = t.slice(0, sep);
        }
        current.nodes.push({ type: 'text', text: t });
      } else {
        output.push({ type: 'text', text: tok.text });
      }
    } else {
      const cloze = open.pop();
      if (cloze) {
        const parent = open[open.length - 1];
        (parent ? parent.nodes : output).push(cloze);
      } else {
        output.push({ type: 'text', text: '}}' });
      }
    }
  }
  return output;
}

/** @param {Cloze} cloze */
function clozedText(cloze) {
  return cloze.nodes.map((n) => (n.type === 'text' ? n.text : clozedText(n))).join('');
}

/** @param {number[]} ords */
const ordStr = (ords) => ords.join(',');

/**
 * @param {Cloze} cloze
 * @param {number} ord
 * @param {boolean} question
 * @param {{found: boolean}} state
 * @returns {string}
 */
function revealCloze(cloze, ord, question, state) {
  const active = cloze.ordinals.includes(ord);
  if (active) state.found = true;
  /** @param {ClozeNode[]} nodes */
  const inner = (nodes) =>
    nodes.map((n) => (n.type === 'text' ? n.text : revealCloze(n, ord, question, state))).join('');

  if (question && active) {
    const content = inner(cloze.nodes);
    return `<span class="cloze" data-cloze="${escapeAttr(content)}" data-ordinal="${ordStr(cloze.ordinals)}">[${cloze.hint ?? '...'}]</span>`;
  }
  if (active) {
    return `<span class="cloze" data-ordinal="${ordStr(cloze.ordinals)}">${inner(cloze.nodes)}</span>`;
  }
  return `<span class="cloze-inactive" data-ordinal="${ordStr(cloze.ordinals)}">${inner(cloze.nodes)}</span>`;
}

/**
 * Render a cloze field for card number `ord` (1-based). Returns "" when the
 * field has no cloze with that number, like Anki.
 * @param {string} text
 * @param {number} ord
 * @param {boolean} question
 */
export function revealClozeText(text, ord, question) {
  const state = { found: false };
  const out = parseClozes(text)
    .map((n) => (n.type === 'text' ? n.text : revealCloze(n, ord, question, state)))
    .join('');
  return state.found ? out : '';
}

/**
 * @param {ClozeNode} node
 * @param {number} ord
 * @param {boolean} question
 * @param {string[]} out
 */
function collectActive(node, ord, question, out) {
  if (node.type !== 'cloze') return;
  if (node.ordinals.includes(ord)) out.push(question ? (node.hint ?? '...') : clozedText(node));
  for (const child of node.nodes) collectActive(child, ord, question, out);
}

/**
 * Only the active cloze contents (or hints on the question side), joined with ", ".
 * Used by the cloze-only filter. Ref: cloze.rs reveal_cloze_text_only.
 * @param {string} text
 * @param {number} ord
 * @param {boolean} question
 */
export function revealClozeTextOnly(text, ord, question) {
  /** @type {string[]} */
  const out = [];
  for (const node of parseClozes(text)) collectActive(node, ord, question, out);
  return out.join(', ');
}

/**
 * Expected answer for {{type:cloze:Field}}. Identical matches collapse into one.
 * Ref: cloze.rs extract_cloze_for_typing.
 * @param {string} text
 * @param {number} ord
 */
export function extractClozeForTyping(text, ord) {
  /** @type {string[]} */
  const out = [];
  for (const node of parseClozes(text)) collectActive(node, ord, false, out);
  if (out.length === 0) return '';
  if (out.every((s) => s === out[0])) return out[0];
  return out.join(', ');
}

/**
 * Cloze numbers used in the text (0 is ignored).
 * @param {string} text
 * @param {Set<number>} [set]
 */
export function clozeNumbers(text, set = new Set()) {
  /** @param {ClozeNode[]} nodes */
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.type !== 'cloze') continue;
      for (const o of n.ordinals) if (o !== 0) set.add(o);
      walk(n.nodes);
    }
  };
  walk(parseClozes(text));
  return set;
}

/**
 * Cloze numbers across all fields.
 * @param {Iterable<string>} fields
 */
export function clozeNumbersInFields(fields) {
  /** @type {Set<number>} */
  const set = new Set();
  for (const f of fields) clozeNumbers(f, set);
  return set;
}
