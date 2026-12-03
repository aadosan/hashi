/**
 * Import screen (SPEC §7): pick a file, choose options, watch progress, read the summary.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { importApkg, resumeImport } from '../../services/import.js';

const t = strings.importer;

/** @param {import('../../app/context.js').AppContext} app */
export function importScreen(app) {
  const section = h('section', { class: 'screen import' });
  renderForm(app, section);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 */
function renderForm(app, section) {
  const file = h('input', { type: 'file', accept: '.apkg', class: 'input', 'aria-label': t.pick });
  const policy = h(
    'select',
    { class: 'input', name: 'policy' },
    Object.entries(t.policies).map(([v, label]) =>
      h('option', { value: v, selected: v === 'ifNewer' }, label),
    ),
  );
  const scheduling = h('input', { type: 'checkbox', checked: true });
  const schedHint = h('p', { class: 'muted small', hidden: true }, t.schedulingOff);
  scheduling.addEventListener('change', () => (schedHint.hidden = scheduling.checked));
  const startBtn = h('button', { class: 'btn primary', disabled: true }, t.start);
  file.addEventListener('change', () => (startBtn.disabled = !file.files?.length));

  startBtn.addEventListener('click', async () => {
    const f = file.files?.[0];
    if (!f) return;
    const options = {
      updatePolicy: /** @type {any} */ (policy.value),
      importScheduling: scheduling.checked,
    };
    await run(app, section, f, options);
  });

  const pendingBox = h('div');
  app.checkpoints.get().then((cp) => {
    if (!cp) return;
    mount(
      pendingBox,
      h(
        'div',
        { class: 'banner banner-info' },
        h('p', null, t.pending(cp.fileName, cp.ops.length)),
        h(
          'button',
          { class: 'btn primary', onclick: () => resume(app, section, cp.fileName) },
          t.resume,
        ),
      ),
    );
  });

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    pendingBox,
    h(
      'div',
      { class: 'settings-group' },
      h('label', { class: 'field-label' }, t.pick, file),
      h('label', { class: 'field-label' }, t.updatePolicy, policy),
      h('label', { class: 'check' }, scheduling, t.scheduling),
      schedHint,
      h('div', { class: 'actions-row' }, startBtn),
    ),
  );
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {File} file
 * @param {import('../../core/apkg/plan.js').ImportOptions} options
 */
async function run(app, section, file, options) {
  const label = h('p', null, t.phases.parse);
  const bar = h('progress', { max: 1, value: 0, class: 'progress' });
  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    h('div', { class: 'settings-group' }, h('p', { class: 'muted small' }, file.name), label, bar),
  );
  try {
    const bytes = await file.arrayBuffer();
    const summary = await importApkg(
      app.col,
      app.media,
      bytes,
      options,
      (p) => {
        label.textContent = `${t.phases[p.phase]}${p.detail && p.phase === 'media' ? ` (${p.detail})` : ''}`;
        bar.value = p.fraction;
      },
      { checkpoints: app.checkpoints, fileName: file.name },
    );
    renderSummary(app, section, file.name, summary);
  } catch (e) {
    console.error(e);
    mount(
      section,
      h('div', { class: 'screen-header' }, h('h1', null, t.title)),
      h('p', { class: 'warning' }, t.failed(e instanceof Error ? e.message : String(e))),
      h('button', { class: 'btn', onclick: () => renderForm(app, section) }, t.another),
    );
  }
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {string} name
 */
async function resume(app, section, name) {
  const bar = h('progress', { max: 1, value: 0, class: 'progress' });
  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    h('div', { class: 'settings-group' }, h('p', null, t.phases.write), bar),
  );
  try {
    const result = await resumeImport(app.col, app.checkpoints, (p) => (bar.value = p.fraction));
    if (result) renderSummary(app, section, name, result);
    else renderForm(app, section);
  } catch (e) {
    console.error(e);
    mount(
      section,
      h('p', { class: 'warning' }, t.failed(e instanceof Error ? e.message : String(e))),
    );
  }
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {string} name
 * @param {import('../../services/import.js').ImportResult} s
 */
function renderSummary(app, section, name, s) {
  const rows = /** @type {const} */ (['notes', 'cards', 'noteTypes', 'decks', 'deckConfigs']);
  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, s.paused ? t.title : t.done)),
    h('p', { class: 'muted small' }, name),
    s.paused &&
      h('p', { class: 'banner banner-info' }, t.paused(s.paused.remaining, s.paused.total)),
    h(
      'table',
      { class: 'summary-table' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', null, ''),
          h('th', null, t.summaryAdded),
          h('th', null, t.summaryUpdated),
          h('th', null, t.summarySkipped),
        ),
      ),
      h(
        'tbody',
        null,
        rows.map((k) =>
          h(
            'tr',
            null,
            h('th', null, t.rows[k]),
            h('td', null, s[k].added),
            h('td', null, s[k].updated),
            h('td', null, s[k].skipped),
          ),
        ),
      ),
    ),
    h('p', null, t.scheduling2(s.scheduling)),
    s.noteTypeCopies.length > 0 &&
      h('p', { class: 'warning' }, t.copies(s.noteTypeCopies.join(', '))),
    s.media > 0 && h('p', { class: 'banner banner-info' }, t.mediaLocal(s.media)),
    s.unsupported.length > 0 && [
      h('h2', { class: 'small-heading' }, t.unsupported),
      h(
        'ul',
        null,
        s.unsupported.map((u) => h('li', null, u)),
      ),
    ],
    h(
      'div',
      { class: 'actions-row' },
      h('a', { class: 'btn primary', href: '/', 'data-link': true }, t.toDecks),
      h('button', { class: 'btn', onclick: () => renderForm(app, section) }, t.another),
    ),
  );
}
