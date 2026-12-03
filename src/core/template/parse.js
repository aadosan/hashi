/**
 * Anki card template parser.
 * Behavior follows rslib/src/template.rs (tokens, classify_handle, parse_inner).
 */

/**
 * @typedef {{type: 'text', text: string}
 *   | {type: 'comment', text: string}
 *   | {type: 'replacement', key: string, filters: string[]}
 *   | {type: 'conditional', key: string, negated: boolean, children: TemplateNode[]}} TemplateNode
 */

export class TemplateError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const ALT_SYNTAX_DIRECTIVE = '{{=<% %>=}}';

/**
 * @param {string} template
 * @returns {Generator<{kind: 'text' | 'comment' | 'handle', text: string}>}
 */
function* lex(template) {
  let open = '{{';
  let close = '}}';
  if (template.trimStart().startsWith(ALT_SYNTAX_DIRECTIVE)) {
    template = template.trimStart().slice(ALT_SYNTAX_DIRECTIVE.length);
    open = '<%';
    close = '%>';
  }
  let pos = 0;
  let textStart = 0;
  while (pos < template.length) {
    if (template.startsWith(open, pos)) {
      const end = template.indexOf(close, pos + open.length);
      if (end !== -1) {
        if (pos > textStart) yield { kind: 'text', text: template.slice(textStart, pos) };
        yield { kind: 'handle', text: template.slice(pos + open.length, end) };
        pos = end + close.length;
        textStart = pos;
        continue;
      }
    }
    if (template.startsWith('<!--', pos)) {
      const end = template.indexOf('-->', pos + 4);
      if (end !== -1) {
        if (pos > textStart) yield { kind: 'text', text: template.slice(textStart, pos) };
        yield { kind: 'comment', text: template.slice(pos + 4, end) };
        pos = end + 3;
        textStart = pos;
        continue;
      }
    }
    pos++;
  }
  if (template.length > textStart) yield { kind: 'text', text: template.slice(textStart) };
}

/**
 * Classify a handlebar by its leading character. Leading "{" are trimmed so
 * that {{{Field}}} works like {{Field}}.
 * @param {string} s
 */
function classify(s) {
  const start = s.replace(/^\{+/, '').trim();
  if (start.length < 2) return { kind: 'replacement', value: start };
  if (start[0] === '#') return { kind: 'open', value: start.slice(1).trimStart() };
  if (start[0] === '^') return { kind: 'openNegated', value: start.slice(1).trimStart() };
  if (start[0] === '/') return { kind: 'close', value: start.slice(1).trimStart() };
  return { kind: 'replacement', value: start };
}

/**
 * Parse a template into a node tree.
 * Filters are returned in application order (closest to the field first):
 * "{{one:two:Field}}" gives key "Field", filters ["two", "one"].
 * @param {string} template
 * @returns {TemplateNode[]}
 * @throws {TemplateError}
 */
export function parseTemplate(template) {
  const tokens = lex(template);
  /** @type {{key: string | null, nodes: TemplateNode[], negated: boolean}[]} */
  const stack = [{ key: null, nodes: [], negated: false }];

  for (const tok of tokens) {
    const top = stack[stack.length - 1];
    if (tok.kind === 'text') {
      top.nodes.push({ type: 'text', text: tok.text });
      continue;
    }
    if (tok.kind === 'comment') {
      top.nodes.push({ type: 'comment', text: tok.text });
      continue;
    }
    const h = classify(tok.text);
    if (h.kind === 'replacement') {
      const parts = h.value.split(':');
      const key = /** @type {string} */ (parts.pop());
      top.nodes.push({ type: 'replacement', key, filters: parts.reverse() });
    } else if (h.kind === 'open' || h.kind === 'openNegated') {
      stack.push({ key: h.value, nodes: [], negated: h.kind === 'openNegated' });
    } else {
      if (top.key === null) {
        throw new TemplateError(`Found {{/${h.value}}}, but no matching opening tag.`, 'notOpen');
      }
      if (top.key !== h.value) {
        throw new TemplateError(
          `Found {{/${h.value}}}, but expected {{/${top.key}}}.`,
          'wrongClose',
        );
      }
      stack.pop();
      stack[stack.length - 1].nodes.push({
        type: 'conditional',
        key: top.key,
        negated: top.negated,
        children: top.nodes,
      });
    }
  }

  if (stack.length > 1) {
    const open = stack[stack.length - 1].key;
    throw new TemplateError(`Missing {{/${open}}}.`, 'notClosed');
  }
  return stack[0].nodes;
}

/**
 * True if key is a card-number conditional like "c2". Ref: template.rs is_cloze_conditional.
 * @param {string} key
 */
export function isClozeConditional(key) {
  return /^c\d+$/.test(key);
}

/**
 * True if the template renders something non-empty with these fields.
 * Ref: template.rs template_is_empty (check_negated = true).
 * @param {TemplateNode[]} nodes
 * @param {Set<string>} nonEmpty
 * @returns {boolean}
 */
export function rendersWithFields(nodes, nonEmpty) {
  for (const node of nodes) {
    if (node.type === 'replacement') {
      if (nonEmpty.has(node.key)) return true;
    } else if (node.type === 'conditional') {
      const has = nonEmpty.has(node.key);
      if (node.negated ? has : !has) continue;
      if (rendersWithFields(node.children, nonEmpty)) return true;
    }
  }
  return false;
}

/**
 * Field names referenced with a cloze filter. Ref: template.rs all_referenced_cloze_field_names.
 * @param {TemplateNode[]} nodes
 * @param {Set<string>} [out]
 */
export function clozeFieldNames(nodes, out = new Set()) {
  for (const node of nodes) {
    if (node.type === 'replacement' && node.filters.includes('cloze')) out.add(node.key);
    else if (node.type === 'conditional') clozeFieldNames(node.children, out);
  }
  return out;
}
