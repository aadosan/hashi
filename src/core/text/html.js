/**
 * HTML/text helpers matching Anki's behavior.
 * Reference: rslib/src/text.rs (strip_html, decode_entities, html_to_text_line).
 */

// Comments, style and script blocks, then any tag. Same order as Anki's HTML regex.
const HTML_RE =
  /(<!--[\s\S]*?-->)|(<style[\s\S]*?>[\s\S]*?<\/style>)|(<script[\s\S]*?>[\s\S]*?<\/script>)|(<[\s\S]*?>)/gi;

const NAMED_ENTITIES = /** @type {Record<string, string>} */ ({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
});

/**
 * Decode HTML entities. Non-breaking spaces become plain spaces, like Anki.
 * Handles the common named entities plus numeric ones.
 * @param {string} text
 */
export function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, code) => {
      if (code[0] === '#') {
        const n =
          code[1] === 'x' || code[1] === 'X'
            ? parseInt(code.slice(2), 16)
            : parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      const named = NAMED_ENTITIES[code.toLowerCase()];
      return named ?? m;
    })
    .replace(/\xa0/g, ' ');
}

/** @param {string} html */
export function stripHtmlPreservingEntities(html) {
  return html.replace(HTML_RE, '');
}

/** @param {string} html */
export function stripHtml(html) {
  return decodeEntities(stripHtmlPreservingEntities(html));
}

const LINEBREAK_TAGS_RE =
  /<\/?(?:br|address|article|aside|blockquote|canvas|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|noscript|ol|output|p|pre|section|table|tfoot|ul|video)>/gi;

/**
 * Strip HTML for text-to-speech; block tags become spaces. Ref: text.rs strip_html_for_tts.
 * @param {string} html
 */
export function stripHtmlForTts(html) {
  return stripHtml(html.replace(LINEBREAK_TAGS_RE, ' '));
}

/**
 * One-line plain text for lists and AI context: line breaks become spaces,
 * [[type:]] and [sound:] tags are removed. Ref: text.rs html_to_text_line.
 * @param {string} html
 */
export function htmlToTextLine(html) {
  return stripHtml(
    html
      .replace(/<br\s*\/?>|<div>|\n/gi, ' ')
      .replace(/\[\[type:[^\]]+\]\]/g, '')
      .replace(/\[sound:[^\]]+\]/g, ''),
  ).trim();
}

/** Minimal escaping for text content. @param {string} text */
export function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Escaping for attribute values. @param {string} text */
export function escapeAttr(text) {
  return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/**
 * True if the field holds only whitespace and/or empty br/div tags.
 * Ref: rslib/src/template.rs field_is_empty.
 * @param {string} text
 */
export function fieldIsEmpty(text) {
  return /^(?:\s|<\/?(?:br|div) ?\/?>)*$/i.test(text);
}
