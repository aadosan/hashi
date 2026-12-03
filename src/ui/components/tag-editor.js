/**
 * Tag editor modelled on Anki's: a collapsible "N tags" header and one chip per
 * tag. Hierarchical tags show only their last part ("…::both"), the full tag is
 * in the tooltip and appears when the chip is clicked for editing.
 * Space, Enter or comma commits the typed tag; Backspace in an empty box edits
 * the last tag. Suggestions come from tags already in the collection.
 */
import { h, mount, readPref, writePref } from '../dom.js';
import { strings } from '../../strings/index.js';
import { normalizeTags } from '../../services/collection.js';

const t = strings.editor;

/**
 * Short label for a tag: "a::b::c" -> "…::c".
 * @param {string} tag
 */
export function shortTag(tag) {
  const i = tag.lastIndexOf('::');
  return i === -1 ? tag : `…::${tag.slice(i + 2)}`;
}

let listId = 0;

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Small stroke icon that takes the text colour.
 * @param {string} d  path data (24x24 viewBox)
 * @param {string} cls
 */
function icon(d, cls) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

const TAG_ICON = 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9z M7.5 7.5h.01';
const TRASH_ICON = 'M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3';

/**
 * @param {object} p
 * @param {string[]} p.tags
 * @param {string[]} p.suggestions   all tags in the collection
 * @param {() => void} p.onChange
 * @returns {{el: HTMLElement, getTags: () => string[], setTags: (tags: string[]) => void, focus: () => void}}
 */
export function createTagEditor({ tags, suggestions, onChange }) {
  let current = normalizeTags(tags);
  const datalistId = `tag-suggestions-${++listId}`;
  const datalist = h(
    'datalist',
    { id: datalistId },
    suggestions.map((s) => h('option', { value: s })),
  );
  const input = h('input', {
    class: 'tag-input',
    list: datalistId,
    placeholder: t.tagsPlaceholder,
    'aria-label': t.tags,
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
  });
  const chips = h('div', { class: 'tag-chips' });
  const countLabel = h('span', null);
  const details = h(
    'details',
    { class: 'tag-editor', open: readPref('editor.tagsOpen', true) },
    h('summary', null, countLabel),
    h(
      'div',
      {
        class: 'tag-box',
        onclick: (/** @type {MouseEvent} */ e) => e.target === e.currentTarget && input.focus(),
      },
      icon(TAG_ICON, 'tag-icon'),
      chips,
      input,
      datalist,
    ),
  );
  details.addEventListener('toggle', () => writePref('editor.tagsOpen', details.open));

  /** @param {string[]} next */
  const commit = (next) => {
    current = normalizeTags(next);
    render();
    onChange();
  };

  /** Add whatever is typed (may contain several space-separated tags). */
  const addTyped = () => {
    const typed = input.value.trim();
    if (!typed) return;
    input.value = '';
    commit([...current, ...typed.split(/[\s,]+/)]);
  };

  /** @param {number} i */
  const editChip = (i) => {
    const tag = current[i];
    commit(current.filter((_, j) => j !== i));
    input.value = tag;
    input.focus();
  };

  function render() {
    countLabel.textContent = t.tagCount(current.length);
    mount(
      chips,
      current.map((tag, i) =>
        h(
          'span',
          { class: 'tag-chip', title: tag },
          h(
            'button',
            {
              type: 'button',
              class: 'tag-label',
              onclick: () => editChip(i),
              'aria-label': `${t.editTag}: ${tag}`,
            },
            shortTag(tag),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'tag-remove',
              'aria-label': `${t.removeTag}: ${tag}`,
              onclick: () => commit(current.filter((_, j) => j !== i)),
            },
            icon(TRASH_ICON, 'tag-trash'),
          ),
        ),
      ),
    );
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter' || e.key === ',') {
      // Ctrl+Enter saves the note: commit first, then let it bubble
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        addTyped();
        return;
      }
      e.preventDefault();
      addTyped();
    } else if (e.key === 'Backspace' && input.value === '' && current.length) {
      e.preventDefault();
      editChip(current.length - 1);
    }
  });
  // picking a suggestion from the list commits it right away (typed text does not)
  input.addEventListener('input', (e) => {
    const picked =
      !(/** @type {InputEvent} */ (e).inputType) ||
      /** @type {InputEvent} */ (e).inputType === 'insertReplacementText';
    if (picked && suggestions.includes(input.value)) addTyped();
  });
  input.addEventListener('blur', addTyped);

  render();
  return {
    el: details,
    getTags: () => normalizeTags([...current, ...input.value.split(/[\s,]+/)]),
    setTags: (next) => {
      input.value = '';
      current = normalizeTags(next);
      render();
    },
    focus: () => {
      details.open = true;
      input.focus();
    },
  };
}
