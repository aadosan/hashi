/**
 * Rich-text field editor (SPEC §5): contenteditable with bold / italic /
 * underline / ruby / clear formatting, a per-field HTML source toggle, a pin
 * for sticky fields, and cloze shortcuts handled by the parent editor.
 */
import DOMPurify from 'dompurify';
import { h } from '../dom.js';
import { strings } from '../../strings/index.js';
import { fieldIsEmpty } from '../../core/text/html.js';

const t = strings.editor;

const PASTE_TAGS = [
  'b',
  'strong',
  'i',
  'em',
  'u',
  'br',
  'div',
  'p',
  'span',
  'ruby',
  'rb',
  'rt',
  'sub',
  'sup',
  'ul',
  'ol',
  'li',
  'img',
  'a',
];

/** @param {string} html */
const cleanPaste = (html) =>
  DOMPurify.sanitize(html, { ALLOWED_TAGS: PASTE_TAGS, ALLOWED_ATTR: ['src', 'href'] });

/**
 * Normalize editor HTML: an editor that only holds <br> or whitespace is empty.
 * @param {string} html
 */
export function normalizeFieldHtml(html) {
  return fieldIsEmpty(html) ? '' : html;
}

/**
 * Show local media in the editor without changing the stored HTML: the original
 * filename moves to data-media-src and src gets a blob URL; `storedHtml` undoes it.
 * @param {HTMLElement} root
 * @param {((name: string) => Promise<string | null>) | undefined} resolveMedia
 */
function showMedia(root, resolveMedia) {
  if (!resolveMedia) return;
  for (const img of root.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src') ?? '';
    if (/^(https?:|data:|blob:)/.test(src)) continue;
    img.setAttribute('data-media-src', src);
    resolveMedia(decodeURIComponent(src)).then((url) => {
      if (url && img.getAttribute('data-media-src') === src) img.setAttribute('src', url);
    });
  }
}

/** @param {HTMLElement} root */
function storedHtml(root) {
  if (!root.querySelector('img[data-media-src]')) return root.innerHTML;
  const copy = /** @type {HTMLElement} */ (root.cloneNode(true));
  for (const img of copy.querySelectorAll('img[data-media-src]')) {
    img.setAttribute('src', img.getAttribute('data-media-src') ?? '');
    img.removeAttribute('data-media-src');
  }
  return copy.innerHTML;
}

/**
 * @typedef {object} FieldEditor
 * @property {HTMLElement} el
 * @property {() => string} getValue
 * @property {(html: string) => void} setValue
 * @property {() => void} focus
 * @property {(html: string) => void} insertHtml  replace the selection
 * @property {() => string} selectedHtml
 * @property {(n: number) => void} caretBack     move the caret back by n characters
 */

/**
 * @param {object} p
 * @param {string} p.name
 * @param {string} p.value
 * @param {boolean} p.sticky
 * @param {(sticky: boolean) => void} p.onStickyChange
 * @param {() => void} p.onInput
 * @param {(ed: FieldEditor) => void} p.onFocus
 * @param {(name: string) => Promise<string | null>} [p.resolveMedia]
 * @returns {FieldEditor}
 */
export function createFieldEditor({
  name,
  value,
  sticky,
  onStickyChange,
  onInput,
  onFocus,
  resolveMedia,
}) {
  const rich = h('div', {
    class: 'field-rich',
    contenteditable: 'true',
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-label': name,
    spellcheck: 'true',
  });
  rich.innerHTML = value;
  showMedia(rich, resolveMedia);
  const source = h('textarea', {
    class: 'field-source',
    'aria-label': `${name} HTML`,
    hidden: true,
    spellcheck: 'false',
  });
  let htmlMode = false;

  const pin = h(
    'button',
    {
      type: 'button',
      class: `icon-btn pin ${sticky ? 'active' : ''}`,
      title: t.pin,
      'aria-pressed': String(sticky),
    },
    '📌',
  );
  pin.addEventListener('click', () => {
    sticky = !sticky;
    pin.classList.toggle('active', sticky);
    pin.setAttribute('aria-pressed', String(sticky));
    onStickyChange(sticky);
  });

  const htmlBtn = h(
    'button',
    { type: 'button', class: 'icon-btn', title: t.html, 'aria-pressed': 'false' },
    '</>',
  );
  htmlBtn.addEventListener('click', () => {
    htmlMode = !htmlMode;
    htmlBtn.setAttribute('aria-pressed', String(htmlMode));
    if (htmlMode) {
      source.value = storedHtml(rich);
      rich.hidden = true;
      source.hidden = false;
      source.focus();
    } else {
      rich.innerHTML = source.value;
      showMedia(rich, resolveMedia);
      source.hidden = true;
      rich.hidden = false;
      rich.focus();
    }
  });

  rich.addEventListener('input', onInput);
  source.addEventListener('input', onInput);
  rich.addEventListener('paste', (e) => {
    const html = e.clipboardData?.getData('text/html');
    const text = e.clipboardData?.getData('text/plain') ?? '';
    e.preventDefault();
    if (html) document.execCommand('insertHTML', false, cleanPaste(html));
    else document.execCommand('insertText', false, text);
  });

  const el = h(
    'div',
    { class: 'field' },
    h(
      'div',
      { class: 'field-head' },
      h('span', { class: 'field-name' }, name),
      h('span', { class: 'field-tools' }, htmlBtn, pin),
    ),
    rich,
    source,
  );

  /** @type {FieldEditor} */
  const ed = {
    el,
    getValue: () => normalizeFieldHtml(htmlMode ? source.value : storedHtml(rich)),
    setValue: (html) => {
      rich.innerHTML = html;
      showMedia(rich, resolveMedia);
      source.value = html;
    },
    focus: () => (htmlMode ? source : rich).focus(),
    insertHtml: (html) => {
      if (htmlMode) {
        const { selectionStart: s, selectionEnd: e } = source;
        source.setRangeText(html, s, e, 'end');
        onInput();
      } else {
        rich.focus();
        document.execCommand('insertHTML', false, html);
      }
    },
    caretBack: (n) => {
      if (htmlMode) {
        const p = Math.max(0, source.selectionStart - n);
        source.setSelectionRange(p, p);
        return;
      }
      const s = window.getSelection();
      for (let i = 0; i < n; i++) s?.modify?.('move', 'backward', 'character');
    },
    selectedHtml: () => {
      if (htmlMode) return source.value.slice(source.selectionStart, source.selectionEnd);
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !rich.contains(sel.anchorNode)) return '';
      const div = document.createElement('div');
      div.append(sel.getRangeAt(0).cloneContents());
      return div.innerHTML;
    },
  };
  rich.addEventListener('focus', () => onFocus(ed));
  source.addEventListener('focus', () => onFocus(ed));
  return ed;
}

/**
 * Formatting toolbar acting on the focused field.
 * @param {() => FieldEditor | null} active
 * @param {() => void} onCloze
 */
export function createToolbar(active, onCloze) {
  /** @param {string} label @param {string} title @param {() => void} fn @param {string} [cls] */
  const btn = (label, title, fn, cls = '') =>
    h(
      'button',
      {
        type: 'button',
        class: `icon-btn ${cls}`,
        title,
        'aria-label': title,
        // keep focus (and selection) in the field
        onmousedown: (/** @type {Event} */ e) => e.preventDefault(),
        onclick: fn,
      },
      label,
    );
  const exec = (/** @type {string} */ cmd) => () => {
    active()?.focus();
    document.execCommand(cmd);
  };
  return h(
    'div',
    { class: 'toolbar', role: 'toolbar' },
    btn('B', t.bold, exec('bold'), 'tb-bold'),
    btn('I', t.italic, exec('italic'), 'tb-italic'),
    btn('U', t.underline, exec('underline'), 'tb-underline'),
    btn('あ[]', t.ruby, () => {
      const ed = active();
      if (!ed) return;
      const sel = ed.selectedHtml();
      // Anki furigana syntax: a space before the base keeps it separate from preceding text
      ed.insertHtml(` ${sel || ''}[]`);
      ed.caretBack(1); // inside the brackets
    }),
    btn('⌫', t.clearFormat, () => {
      active()?.focus();
      document.execCommand('removeFormat');
    }),
    btn('[…]', t.cloze, onCloze),
  );
}
