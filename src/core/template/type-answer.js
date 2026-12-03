/**
 * Type-in-the-answer support.
 * Placeholder handling follows aqt/reviewer.py (typeAnsQuestionFilter / typeAnsAnswerFilter);
 * comparison follows rslib/src/typeanswer.rs (compare_answer, Diff, DiffNonCombining).
 */
import { getOpcodes } from './diff.js';
import { extractClozeForTyping } from './cloze.js';
import { stripHtml, escapeHtml } from '../text/html.js';

const TYPE_RE = /\[\[type:(.+?)\]\]/g;

/**
 * @typedef {object} TypeAnswerSpec
 * @property {string} expected     expected answer text (HTML; stripped before comparing)
 * @property {boolean} combining   false with nc: (ignore combining marks)
 * @property {boolean} ignoreCase  true with ci:
 * @property {string} field        name of the field the card checks
 */

/**
 * Find the first [[type:...]] placeholder and resolve the expected answer.
 * @param {string} html  rendered question
 * @param {Record<string, string>} fields
 * @param {number} cardOrd 0-based
 * @returns {{spec: TypeAnswerSpec | null, warning: string | null}}
 */
export function findTypeAnswer(html, fields, cardOrd) {
  const m = new RegExp(TYPE_RE.source).exec(html);
  if (!m) return { spec: null, warning: null };
  const parts = m[1].split(':');
  const field = /** @type {string} */ (parts.pop());
  const mods = new Set(parts);
  if (!(field in fields)) return { spec: null, warning: `Type answer: unknown field ${field}` };
  const raw = fields[field];
  return {
    spec: {
      expected: mods.has('cloze') ? extractClozeForTyping(raw, cardOrd + 1) : raw,
      combining: !mods.has('nc'),
      ignoreCase: mods.has('ci'),
      field,
    },
    warning: null,
  };
}

const INPUT_HTML =
  '<div class="typeans-wrap"><input type="text" id="typeans" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></div>';

/**
 * Question side: the first placeholder becomes the input box, others are removed.
 * @param {string} html
 * @param {boolean} hasSpec
 */
export function questionWithInput(html, hasSpec) {
  let first = true;
  return html.replace(TYPE_RE, () => {
    if (!hasSpec || !first) return '';
    first = false;
    return INPUT_HTML;
  });
}

/**
 * Answer side: placeholders become the comparison.
 * @param {string} html
 * @param {TypeAnswerSpec | null} spec
 * @param {string} typed
 */
export function answerWithComparison(html, spec, typed) {
  if (!spec) return html.replace(TYPE_RE, '');
  const result = compareAnswer(spec.expected, typed, spec.combining, spec.ignoreCase);
  return html.replace(TYPE_RE, () => result);
}

/** @param {string} expected */
function stripExpected(expected) {
  const noAv = expected
    .replace(/\[sound:[^\]]+\]/g, '')
    .replace(/\[anki:tts[^\]]*\][\s\S]*?\[\/anki:tts\]/g, '');
  const noBreaks = noAv.replace(/(\n|<br\s?\/?>|<\/?div>)+/gi, ' ');
  return stripHtml(noBreaks).trim();
}

/** @param {string} s */
const isCombining = (s) => /\p{M}/u.test(s);

/** @param {string[]} chars */
function foldCase(chars) {
  return chars.map((c) => {
    if (c === 'ς') return 'σ';
    if (c === 'ſ') return 's';
    const lower = c.toLowerCase();
    return [...lower][0] ?? c;
  });
}

/**
 * @typedef {{text: string, kind: 'good' | 'bad' | 'missing'}} Token
 */

/** @param {Token} t */
const cls = (t) => (t.kind === 'good' ? 'typeGood' : t.kind === 'bad' ? 'typeBad' : 'typeMissed');

/**
 * Prefix a leading mark with a no-break space so it does not join the previous token.
 * @param {string} text
 */
const isolateMark = (text) => (text && isCombining([...text][0]) ? `\xa0${text}` : text);

/** @param {Token[]} tokens */
function renderTokens(tokens) {
  return tokens
    .map((t) => `<span class=${cls(t)}>${escapeHtml(isolateMark(t.text))}</span>`)
    .join('');
}

/**
 * Compare typed text against the expected answer and return Anki-style HTML.
 * @param {string} expectedHtml
 * @param {string} typed
 * @param {boolean} [combining]
 * @param {boolean} [ignoreCase]
 */
export function compareAnswer(expectedHtml, typed, combining = true, ignoreCase = false) {
  const expected = stripExpected(expectedHtml);
  if (typed === '') return `<code id=typeans>${escapeHtml(expected)}</code>`;

  /** @type {string[]} */
  let typedChars;
  /** @type {string[]} */
  let expectedChars;
  /** @type {string[] | null} */
  let expectedSplit = null;
  if (combining) {
    typedChars = [...typed.normalize('NFC')];
    expectedChars = [...expected.normalize('NFC')];
  } else {
    typedChars = [...typed.normalize('NFKD')].filter((c) => !isCombining(c));
    expectedChars = [];
    expectedSplit = [];
    for (const c of expected.normalize('NFKD')) {
      if (isCombining(c)) {
        if (expectedSplit.length) expectedSplit[expectedSplit.length - 1] += c;
      } else {
        expectedChars.push(c);
        expectedSplit.push(c);
      }
    }
  }

  const typedDiff = ignoreCase ? foldCase(typedChars) : typedChars;
  const expectedDiff = ignoreCase ? foldCase(expectedChars) : expectedChars;

  if (
    typedDiff.length === expectedDiff.length &&
    typedDiff.every((c, i) => c === expectedDiff[i])
  ) {
    const shown = combining ? expectedChars.join('') : expected;
    return `<code id=typeans><span class=typeGood>${escapeHtml(shown)}</span></code>`;
  }

  /** @type {Token[]} */
  const typedTokens = [];
  /** @type {Token[]} */
  const expectedTokens = [];
  for (const [tag, i1, i2, j1, j2] of getOpcodes(typedDiff, expectedDiff)) {
    const t = typedChars.slice(i1, i2).join('');
    const e = expectedChars.slice(j1, j2).join('');
    if (tag === 'equal') {
      typedTokens.push({ text: t, kind: 'good' });
      expectedTokens.push({ text: e, kind: 'good' });
    } else if (tag === 'delete') {
      typedTokens.push({ text: t, kind: 'bad' });
    } else if (tag === 'insert') {
      typedTokens.push({ text: '-'.repeat(j2 - j1), kind: 'missing' });
      expectedTokens.push({ text: e, kind: 'missing' });
    } else {
      typedTokens.push({ text: t, kind: 'bad' });
      expectedTokens.push({ text: e, kind: 'missing' });
    }
  }

  let expectedHtmlOut;
  if (expectedSplit) {
    // show combining marks in the expected line even though they were ignored
    let idx = 0;
    expectedHtmlOut = expectedTokens
      .map((t) => {
        const n = [...t.text].length;
        const txt = expectedSplit.slice(idx, idx + n).join('');
        idx += n;
        return `<span class=${cls(t)}>${escapeHtml(txt)}</span>`;
      })
      .join('');
  } else {
    expectedHtmlOut = renderTokens(expectedTokens);
  }
  return `<code id=typeans>${renderTokens(typedTokens)}<br><span id=typearrow>&darr;</span><br>${expectedHtmlOut}</code>`;
}
