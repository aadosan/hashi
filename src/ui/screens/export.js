/**
 * Export screen (SPEC §8): a deck with its subdecks or the whole collection as an
 * Anki package, with or without scheduling and media.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { exportApkg } from '../../services/export.js';
import { loadSql } from '../../app/sql.js';

const t = strings.exporter;

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{deckId?: string}} params
 */
export function exportScreen(app, params) {
  const section = h('section', { class: 'screen export' });
  renderForm(app, section, params.deckId ? Number(params.deckId) : null);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {number | null} preselected
 */
async function renderForm(app, section, preselected) {
  const decks = [...(await app.col.listDecks())].sort((a, b) => a.name.localeCompare(b.name));
  const deckSelect = h(
    'select',
    { class: 'input', 'aria-label': t.deck },
    h('option', { value: '' }, t.wholeCollection),
    decks.map((d) => h('option', { value: String(d.id), selected: d.id === preselected }, d.name)),
  );
  const scheduling = h('input', { type: 'checkbox', checked: true });
  const schedHint = h('p', { class: 'muted small', hidden: true }, t.schedulingOff);
  scheduling.addEventListener('change', () => (schedHint.hidden = scheduling.checked));
  const media = h('input', { type: 'checkbox', checked: true });
  const startBtn = h('button', { class: 'btn primary' }, t.start);
  startBtn.addEventListener('click', () =>
    run(app, section, {
      deckId: deckSelect.value ? Number(deckSelect.value) : null,
      includeScheduling: scheduling.checked,
      includeMedia: media.checked,
    }),
  );

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    h(
      'div',
      { class: 'settings-group' },
      h('label', { class: 'field-label' }, t.deck, deckSelect),
      h('label', { class: 'check' }, scheduling, t.scheduling),
      schedHint,
      h('label', { class: 'check' }, media, t.media),
      h('p', { class: 'muted small' }, t.mediaHint),
      h('p', { class: 'muted small' }, t.format),
      h('div', { class: 'actions-row' }, startBtn),
    ),
  );
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {import('../../services/export.js').ExportOptions} options
 */
async function run(app, section, options) {
  const bar = h('progress', { max: 1, value: 0, class: 'progress' });
  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    h('div', { class: 'settings-group' }, h('p', null, t.working), bar),
  );
  try {
    const result = await exportApkg(app.col, app.media, options, {
      SQL: await loadSql(),
      onProgress: (_step, f) => (bar.value = f),
    });
    const save = () => saveFile(result.bytes, result.fileName);
    mount(
      section,
      h('div', { class: 'screen-header' }, h('h1', null, t.done)),
      h(
        'div',
        { class: 'settings-group' },
        h('p', null, h('strong', null, result.fileName)),
        h(
          'p',
          { class: 'muted' },
          t.summary(
            result.counts.notes,
            result.counts.cards,
            result.counts.revlog,
            result.counts.media,
          ),
        ),
        result.missingMedia.length > 0 &&
          h(
            'p',
            { class: 'warning small' },
            t.missingMedia(result.missingMedia.length, result.missingMedia.slice(0, 5).join(', ')),
          ),
        h(
          'div',
          { class: 'actions-row' },
          h('button', { class: 'btn primary', onclick: save }, t.save),
          h(
            'button',
            { class: 'btn', onclick: () => renderForm(app, section, options.deckId) },
            t.another,
          ),
        ),
      ),
    );
    await save();
  } catch (e) {
    mount(
      section,
      h('div', { class: 'screen-header' }, h('h1', null, t.title)),
      h('p', { class: 'warning' }, t.failed(e instanceof Error ? e.message : String(e))),
      h(
        'button',
        { class: 'btn', onclick: () => renderForm(app, section, options.deckId) },
        t.another,
      ),
    );
  }
}

/**
 * Hand the file to the user: the share sheet in the installed iOS app (it has no
 * downloads folder), a download elsewhere.
 * @param {Uint8Array} bytes
 * @param {string} name
 */
async function saveFile(bytes, name) {
  const type = 'application/octet-stream';
  const file = new File([/** @type {BlobPart} */ (bytes)], name, { type });
  const standalone =
    /** @type {any} */ (navigator).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches;
  if (standalone && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (/** @type {any} */ (e)?.name === 'AbortError') return; // closed the share sheet
    }
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
