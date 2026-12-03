/**
 * Render a card's question and answer from note fields.
 * Behavior follows rslib/src/template.rs (render_into, evaluate_conditional, render_card)
 * and rslib/src/notetype/render.rs (special fields, c<N> card conditional).
 */
import { parseTemplate, isClozeConditional, rendersWithFields, TemplateError } from './parse.js';
import { applyFilters } from './filters.js';
import { clozeNumbersInFields } from './cloze.js';
import { fieldIsEmpty, escapeHtml } from '../text/html.js';

/** @typedef {import('./parse.js').TemplateNode} TemplateNode */

/**
 * @typedef {object} RenderInput
 * @property {string} qfmt
 * @property {string} afmt
 * @property {Record<string, string>} fields   field name -> HTML (note fields plus special fields)
 * @property {number} cardOrd                  0-based
 * @property {boolean} isCloze
 */

/**
 * @typedef {object} RenderOutput
 * @property {string} question
 * @property {string} answer
 * @property {boolean} isEmpty     front side is blank (or cloze number missing)
 * @property {string | null} error template syntax / missing field error
 * @property {string[]} warnings   unknown filters etc.
 */

/**
 * @typedef {object} Ctx
 * @property {Record<string, string>} fields
 * @property {Set<string>} nonEmpty
 * @property {number} cardOrd
 * @property {string | null} frontSide  null while rendering the question
 * @property {string[]} warnings
 */

/**
 * @param {TemplateNode[]} nodes
 * @param {Ctx} ctx
 * @returns {string}
 */
function renderNodes(nodes, ctx) {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out += node.text;
        break;
      case 'comment':
        out += `<!--${node.text}-->`;
        break;
      case 'replacement': {
        if (node.key === 'FrontSide') {
          // A popular template expects {{FrontSide}} to be empty on the front side.
          out += ctx.frontSide ?? '';
          break;
        }
        if (node.key === '' && node.filters.length) break; // filter with no field: nothing to do
        if (!(node.key in ctx.fields)) {
          const prefix = node.filters
            .slice()
            .reverse()
            .map((f) => `${f}:`)
            .join('');
          throw new TemplateError(
            `Found '{{${prefix}${node.key}}}', but there is no field called '${node.key}'.`,
            'fieldNotFound',
          );
        }
        const { text, unknown } = applyFilters(ctx.fields[node.key], node.filters, node.key, {
          cardOrd: ctx.cardOrd,
          question: ctx.frontSide === null,
        });
        for (const f of unknown) ctx.warnings.push(`Unknown filter "${f}" on field "${node.key}"`);
        out += text;
        break;
      }
      case 'conditional': {
        const show = evaluateConditional(node.key, node.negated, ctx);
        // Children are always rendered so errors inside them are still reported.
        const inner = renderNodes(node.children, ctx);
        if (show) out += inner;
        break;
      }
    }
  }
  return out;
}

/**
 * @param {string} key
 * @param {boolean} negated
 * @param {Ctx} ctx
 */
function evaluateConditional(key, negated, ctx) {
  if (ctx.nonEmpty.has(key)) return !negated;
  if (key in ctx.fields || isClozeConditional(key)) return negated;
  throw new TemplateError(
    `Found '{{${negated ? '^' : '#'}${key}}}', but there is no field called '${key}'.`,
    'noSuchConditional',
  );
}

/**
 * @param {Record<string, string>} fields
 */
function nonEmptyFields(fields) {
  const set = new Set();
  for (const [k, v] of Object.entries(fields)) if (!fieldIsEmpty(v)) set.add(k);
  return set;
}

/**
 * Render both sides of a card.
 * @param {RenderInput} input
 * @returns {RenderOutput}
 */
export function renderCard({ qfmt, afmt, fields, cardOrd, isCloze }) {
  // Card-number conditional {{#c1}} for cloze and normal note types. Ref: notetype/render.rs.
  const cardNum = `c${cardOrd + 1}`;
  const allFields = cardNum in fields ? fields : { ...fields, [cardNum]: '1' };
  /** @type {Ctx} */
  const ctx = {
    fields: allFields,
    nonEmpty: nonEmptyFields(allFields),
    cardOrd,
    frontSide: null,
    warnings: [],
  };

  let qnodes;
  let question;
  try {
    qnodes = parseTemplate(qfmt);
    question = renderNodes(qnodes, ctx);
  } catch (e) {
    return errorOutput('Front template has a problem', e, ctx.warnings);
  }

  const isEmpty = isCloze
    ? !clozeNumbersInFields(Object.values(fields)).has(cardOrd + 1)
    : !rendersWithFields(qnodes, ctx.nonEmpty);
  if (isEmpty) {
    const msg = isCloze
      ? `<div class="render-error">No cloze ${cardOrd + 1} found on card.</div>`
      : '<div class="render-error">The front of this card is blank.</div>';
    return {
      question: question + msg,
      answer: msg,
      isEmpty: true,
      error: null,
      warnings: ctx.warnings,
    };
  }

  ctx.frontSide = question;
  let answer;
  try {
    answer = renderNodes(parseTemplate(afmt), ctx);
  } catch (e) {
    return errorOutput('Back template has a problem', e, ctx.warnings, question);
  }
  return { question, answer, isEmpty: false, error: null, warnings: ctx.warnings };
}

/**
 * @param {string} header
 * @param {unknown} e
 * @param {string[]} warnings
 * @param {string} [question]
 * @returns {RenderOutput}
 */
function errorOutput(header, e, warnings, question) {
  const detail = e instanceof Error ? e.message : String(e);
  const html = `<div class="render-error">${escapeHtml(header)}:<br>${escapeHtml(detail)}</div>`;
  return { question: question ?? html, answer: html, isEmpty: false, error: detail, warnings };
}

/**
 * Special fields Anki adds when rendering, unless a note field has the same name.
 * Ref: rslib/src/notetype/render.rs add_special_fields.
 * @param {object} p
 * @param {Record<string, string>} p.noteFields
 * @param {string[]} p.tags
 * @param {string} p.noteTypeName
 * @param {string} p.deckName
 * @param {string} p.templateName
 * @param {number} p.flag
 * @param {number | string} p.cardId
 */
export function buildFieldMap({
  noteFields,
  tags,
  noteTypeName,
  deckName,
  templateName,
  flag,
  cardId,
}) {
  return {
    Tags: tags.join(' '),
    Type: noteTypeName,
    Deck: deckName,
    Subdeck: deckName.split('::').pop() ?? deckName,
    CardFlag: `flag${flag}`,
    Card: templateName,
    CardID: String(cardId),
    ...noteFields,
  };
}
