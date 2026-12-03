/**
 * Turn a card + note into renderable question/answer HTML, the way Anki's
 * reviewer does: template rendering, type-answer placeholders, AV tags.
 */
import { renderCard, buildFieldMap } from '../core/template/render.js';
import {
  findTypeAnswer,
  questionWithInput,
  answerWithComparison,
} from '../core/template/type-answer.js';
import { extractAvTags } from '../core/template/av.js';

/** @typedef {import('../core/model/types.js').Card} Card */
/** @typedef {import('../core/model/types.js').Note} Note */
/** @typedef {import('../core/model/types.js').NoteType} NoteType */

/**
 * @typedef {object} CardContent
 * @property {string} question                 HTML with type input and play buttons
 * @property {(typed: string) => {html: string, av: import('../core/template/av.js').AvTag[]}} answer
 * @property {import('../core/template/av.js').AvTag[]} questionAv
 * @property {boolean} hasTypeAnswer
 * @property {{field: string, expected: string} | null} typeAnswer  the field the card checks and its
 *                                                                expected answer (HTML), for the assistant
 * @property {string} css
 * @property {number} ord
 * @property {string[]} warnings
 */

/**
 * @param {object} p
 * @param {Pick<Card, 'id' | 'ord' | 'flag'>} p.card
 * @param {Pick<Note, 'fields' | 'tags'>} p.note
 * @param {NoteType} p.noteType
 * @param {string} p.deckName
 * @returns {CardContent}
 */
export function cardContent({ card, note, noteType, deckName }) {
  const noteFields = Object.fromEntries(
    noteType.fields.map((f, i) => [f.name, note.fields[i] ?? '']),
  );
  const isCloze = noteType.kind === 'cloze';
  const template = isCloze ? noteType.templates[0] : noteType.templates[card.ord];
  const fields = buildFieldMap({
    noteFields,
    tags: note.tags,
    noteTypeName: noteType.name,
    deckName,
    templateName: template?.name ?? '',
    flag: card.flag,
    cardId: card.id,
  });
  if (!template) {
    const html = '<div class="render-error">This card has no template.</div>';
    return {
      question: html,
      answer: () => ({ html, av: [] }),
      questionAv: [],
      hasTypeAnswer: false,
      typeAnswer: null,
      css: noteType.css,
      ord: card.ord,
      warnings: [],
    };
  }
  const out = renderCard({
    qfmt: template.qfmt,
    afmt: template.afmt,
    fields,
    cardOrd: card.ord,
    isCloze,
  });
  const warnings = [...out.warnings];
  const { spec, warning } = findTypeAnswer(out.question, fields, card.ord);
  if (warning) warnings.push(warning);
  const q = extractAvTags(questionWithInput(out.question, spec !== null), 'q');
  return {
    question: q.html,
    questionAv: q.tags,
    answer: (typed) => {
      const a = extractAvTags(answerWithComparison(out.answer, spec, typed), 'a');
      return { html: a.html, av: a.tags };
    },
    hasTypeAnswer: spec !== null,
    typeAnswer: spec && { field: spec.field, expected: spec.expected },
    css: noteType.css,
    ord: card.ord,
    warnings,
  };
}
