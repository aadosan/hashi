/**
 * Markdown from the AI assistant to safe HTML (SPEC §2: marked + DOMPurify).
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { plainSymbols } from '../core/ai/latex.js';

// breaks: a single newline is a line break, so stacked lines (sentence, kana, romaji) stay apart;
// LaTeX symbols the model slipped in become plain characters
/** @param {string} markdown */
export function markdownToHtml(markdown) {
  const html = /** @type {string} */ (
    marked.parse(plainSymbols(markdown), { async: false, gfm: true, breaks: true })
  );
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
}
