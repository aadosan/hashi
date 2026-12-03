/**
 * Note types (the "Advanced" part of SPEC §5): create (copy), rename, delete;
 * add / rename / reorder / delete fields; edit templates and CSS with live preview.
 * Edits are kept in a draft and saved together; field changes carry note
 * contents along via a field map.
 */
import { h, mount, debounce } from '../dom.js';
import { strings } from '../../strings/index.js';
import { cardKindLabel } from '../../core/model/builtin-notetypes.js';
import { PRODUCTION_DELAY_DAYS } from '../../core/ai/placement.js';
import { cardContent } from '../../services/card-content.js';
import { renderCardView } from '../components/card-view.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog, promptDialog } from '../components/confirm.js';
import { listGroup, row, linkRow } from '../components/form-rows.js';

const t = strings.noteTypes;

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{id?: string}} params
 */
export function noteTypesScreen(app, params) {
  const section = h(
    'section',
    { class: 'screen note-types' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  const render = (/** @type {number | null} */ id) =>
    build(app, section, id, render).catch(toastError);
  render(params.id ? Number(params.id) : null);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {number | null} selectedId
 * @param {(id: number | null) => void} rerender
 */
async function build(app, section, selectedId, rerender) {
  const { col } = app;
  const [types, snap] = await Promise.all([col.listNoteTypes(), col.snapshot()]);
  types.sort((a, b) => a.name.localeCompare(b.name));
  const usage = new Map(
    types.map((nt) => [nt.id, snap.notes.filter((n) => n.noteTypeId === nt.id).length]),
  );
  const current = types.find((nt) => nt.id === selectedId) ?? types[0];

  const list = h(
    'ul',
    { class: 'nt-list' },
    types.map((nt) =>
      h(
        'li',
        null,
        h(
          'button',
          {
            class: `nt-item ${nt.id === current.id ? 'active' : ''}`,
            onclick: () => rerender(nt.id),
          },
          h('span', null, nt.name),
          h(
            'span',
            { class: 'muted small' },
            `${cardKindLabel(nt) !== nt.name ? `${cardKindLabel(nt)} · ` : ''}${t.cards(usage.get(nt.id) ?? 0)}`,
          ),
        ),
      ),
    ),
  );

  const createBtn = h(
    'button',
    {
      class: 'btn',
      onclick: async () => {
        const name = await promptDialog(t.newName, {
          value: `${current.name} (${t.cloneFrom.toLowerCase()})`,
        });
        if (!name) return;
        try {
          rerender(await col.cloneNoteType(current.id, name.trim()));
        } catch (e) {
          toastError(e);
        }
      },
    },
    `${t.create} (${t.cloneFrom} ${current.name})`,
  );

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title), createBtn),
    h(
      'div',
      { class: 'nt-layout' },
      list,
      h(
        'div',
        { class: 'nt-detail' },
        detail(app, current, usage.get(current.id) ?? 0, snap, rerender),
      ),
    ),
  );
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {import('../../core/model/types.js').NoteType} original
 * @param {number} noteCount
 * @param {Awaited<ReturnType<import('../../services/collection.js').CollectionService['snapshot']>>} snap
 * @param {(id: number | null) => void} rerender
 */
function detail(app, original, noteCount, snap, rerender) {
  const { col } = app;
  /** @type {import('../../core/model/types.js').NoteType} */
  const draft = structuredClone(original);
  /** new field index -> original field index, null for new fields */
  /** @type {(number | null)[]} */
  let fieldMap = draft.fields.map((_, i) => i);
  let tplIndex = 0;

  const root = h('div');
  const fieldsBox = h('div', { class: 'nt-fields' });
  const tplBox = h('div', { class: 'nt-templates' });
  const previewHost = h('div', { class: 'preview-host' });
  const saveBtn = h('button', { class: 'btn primary', disabled: true }, strings.common.save);
  const markDirty = () => {
    saveBtn.disabled = false;
  };

  const sampleNote = snap.notes.find((n) => n.noteTypeId === original.id);

  const refreshPreview = debounce(() => {
    const fields = draft.fields.map((f, i) => {
      const old = fieldMap[i];
      const v = sampleNote && old !== null ? sampleNote.fields[old] : '';
      return v || (draft.kind === 'cloze' && i === 0 ? '{{c1::Sample}} text' : `(${f.name})`);
    });
    const content = cardContent({
      card: { id: 0, ord: draft.kind === 'cloze' ? 0 : tplIndex, flag: 0 },
      note: { fields, tags: [] },
      noteType: draft,
      deckName: 'Default',
    });
    const back = content.answer('');
    renderCardView(previewHost, {
      html: `${content.question}<hr>${back.html}`,
      css: content.css,
      ord: tplIndex,
      av: [],
      autoplay: false,
      resolveMedia: app.media.urlFor,
    });
  }, 250);

  function renderFields() {
    mount(
      fieldsBox,
      h('h2', null, t.fields),
      h(
        'ol',
        { class: 'nt-field-list' },
        draft.fields.map((f, i) =>
          h(
            'li',
            null,
            h('span', { class: 'nt-field-name' }, f.name),
            h(
              'button',
              { class: 'icon-btn', title: strings.common.rename, onclick: () => renameField(i) },
              '✎',
            ),
            h(
              'button',
              {
                class: 'icon-btn',
                title: t.moveUp,
                disabled: i === 0,
                onclick: () => moveField(i, -1),
              },
              '↑',
            ),
            h(
              'button',
              {
                class: 'icon-btn',
                title: t.moveDown,
                disabled: i === draft.fields.length - 1,
                onclick: () => moveField(i, 1),
              },
              '↓',
            ),
            h(
              'button',
              {
                class: 'icon-btn danger-text',
                title: strings.common.delete,
                onclick: () => deleteField(i),
              },
              '✕',
            ),
          ),
        ),
      ),
      h('button', { class: 'btn btn-small', onclick: addField }, t.addField),
    );
  }

  /** @param {string} name @param {number} [except] */
  const nameTaken = (name, except) =>
    draft.fields.some((f, i) => i !== except && f.name.toLowerCase() === name.toLowerCase());

  /**
   * Rename references in templates ({{Old}}, {{filter:Old}}, {{#Old}}, {{/Old}}, {{^Old}}),
   * or remove them when `to` is null (conditional contents are kept).
   * Ref: rslib/src/template.rs rename_and_remove_fields.
   * @param {string} from
   * @param {string | null} to
   */
  function renameInTemplates(from, to) {
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\{\\{([#^/]?)((?:[^}:]*:)*)${esc}\\}\\}`, 'g');
    const rep = to === null ? '' : `{{$1$2${to}}}`;
    for (const tpl of draft.templates) {
      tpl.qfmt = tpl.qfmt.replace(re, rep);
      tpl.afmt = tpl.afmt.replace(re, rep);
    }
  }

  /** @param {number} i */
  async function renameField(i) {
    const name = (await promptDialog(t.fieldName, { value: draft.fields[i].name }))?.trim();
    if (!name || name === draft.fields[i].name) return;
    if (nameTaken(name, i)) return toastError(new Error(t.duplicateField));
    renameInTemplates(draft.fields[i].name, name);
    draft.fields[i] = { ...draft.fields[i], name };
    markDirty();
    renderAll();
  }

  /** @param {number} i @param {number} dir */
  function moveField(i, dir) {
    const j = i + dir;
    [draft.fields[i], draft.fields[j]] = [draft.fields[j], draft.fields[i]];
    [fieldMap[i], fieldMap[j]] = [fieldMap[j], fieldMap[i]];
    if (draft.sortField === i) draft.sortField = j;
    else if (draft.sortField === j) draft.sortField = i;
    markDirty();
    renderAll();
  }

  /** @param {number} i */
  async function deleteField(i) {
    if (draft.fields.length <= 1) return toastError(new Error(t.lastField));
    if (
      !(await confirmDialog(t.deleteFieldConfirm(draft.fields[i].name), {
        confirmLabel: strings.common.delete,
        danger: true,
      }))
    )
      return;
    renameInTemplates(draft.fields[i].name, null);
    draft.fields.splice(i, 1);
    fieldMap.splice(i, 1);
    if (draft.sortField >= draft.fields.length) draft.sortField = 0;
    markDirty();
    renderAll();
  }

  async function addField() {
    const name = (await promptDialog(t.fieldName))?.trim();
    if (!name) return;
    if (nameTaken(name)) return toastError(new Error(t.duplicateField));
    draft.fields.push({ name });
    fieldMap.push(null);
    markDirty();
    renderAll();
  }

  function renderTemplates() {
    const tpl = draft.templates[tplIndex];
    /** @param {string} label @param {string} value @param {(v: string) => void} set */
    const area = (label, value, set) =>
      h(
        'label',
        { class: 'field-label' },
        label,
        h('textarea', {
          class: 'code',
          rows: 6,
          spellcheck: 'false',
          value,
          oninput: (/** @type {Event} */ e) => {
            set(/** @type {HTMLTextAreaElement} */ (e.target).value);
            markDirty();
            refreshPreview();
          },
        }),
      );
    mount(
      tplBox,
      h('h2', null, t.templates),
      h(
        'div',
        { class: 'preview-tabs' },
        draft.templates.map((x, i) =>
          h(
            'button',
            {
              class: `tab ${i === tplIndex ? 'active' : ''}`,
              onclick: () => {
                tplIndex = i;
                renderTemplates();
                refreshPreview();
              },
            },
            x.name,
          ),
        ),
        draft.kind === 'normal' &&
          h('button', { class: 'tab', onclick: addTemplate }, `+ ${t.addTemplate}`),
      ),
      area(t.front, tpl.qfmt, (v) => (tpl.qfmt = v)),
      area(t.back, tpl.afmt, (v) => (tpl.afmt = v)),
      area(t.css, draft.css, (v) => (draft.css = v)),
      draft.kind === 'normal' &&
        draft.templates.length > 1 &&
        h(
          'button',
          { class: 'btn btn-small danger-outline', onclick: deleteTemplate },
          `${strings.common.delete} "${tpl.name}"`,
        ),
    );
  }

  async function addTemplate() {
    const name = (
      await promptDialog(t.addTemplate, { value: `Card ${draft.templates.length + 1}` })
    )?.trim();
    if (!name) return;
    draft.templates.push({
      name,
      qfmt: `{{${draft.fields[0].name}}}`,
      afmt: `{{FrontSide}}\n\n<hr id=answer>\n\n{{${draft.fields[1]?.name ?? draft.fields[0].name}}}`,
    });
    tplIndex = draft.templates.length - 1;
    markDirty();
    renderAll();
  }

  async function deleteTemplate() {
    if (draft.templates.length <= 1) return toastError(new Error(t.lastTemplate));
    if (
      !(await confirmDialog(t.deleteTemplateConfirm(draft.templates[tplIndex].name), {
        confirmLabel: strings.common.delete,
        danger: true,
      }))
    )
      return;
    draft.templates.splice(tplIndex, 1);
    tplIndex = 0;
    markDirty();
    renderAll();
  }

  function renderAll() {
    renderFields();
    renderTemplates();
    refreshPreview();
  }

  saveBtn.addEventListener('click', async () => {
    try {
      const fieldsChanged =
        fieldMap.length !== original.fields.length || fieldMap.some((v, i) => v !== i);
      await col.saveNoteType(draft, fieldsChanged ? fieldMap : undefined);
      fieldMap = draft.fields.map((_, i) => i);
      toast(t.saved, {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          rerender(original.id);
        },
      });
      rerender(original.id);
    } catch (e) {
      toastError(e);
    }
  });

  const header = h(
    'div',
    { class: 'nt-header' },
    h('h2', null, draft.name),
    h(
      'span',
      { class: 'muted small' },
      draft.kind === 'cloze' ? t.clozeKind : '',
      ' ',
      t.cards(noteCount),
    ),
    h('span', { class: 'spacer' }),
    h(
      'button',
      {
        class: 'btn btn-small',
        onclick: async () => {
          const name = (await promptDialog(strings.common.rename, { value: draft.name }))?.trim();
          if (!name) return;
          draft.name = name;
          markDirty();
          /** @type {HTMLElement} */ (header.querySelector('h2')).textContent = name;
        },
      },
      strings.common.rename,
    ),
    h(
      'button',
      {
        class: 'btn btn-small danger-outline',
        onclick: async () => {
          if (noteCount > 0) return toastError(new Error(t.inUse));
          if (
            !(await confirmDialog(`${strings.common.delete} "${draft.name}"?`, {
              confirmLabel: strings.common.delete,
              danger: true,
            }))
          )
            return;
          try {
            await col.deleteNoteType(original.id);
            rerender(null);
          } catch (e) {
            toastError(e);
          }
        },
      },
      strings.common.delete,
    ),
    saveBtn,
  );

  // cards of this type can wait for the matching note of another type
  const waitTypes = snap.noteTypes
    .filter((nt) => nt.id !== original.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const waitDays = h('input', {
    class: 'input row-input',
    type: 'number',
    min: 1,
    max: 365,
    step: 1,
    value: String(draft.waitFor?.days ?? PRODUCTION_DELAY_DAYS),
    'aria-label': t.waitDays,
    disabled: !draft.waitFor,
    onchange: () => {
      if (draft.waitFor) draft.waitFor.days = Math.max(1, Math.floor(Number(waitDays.value) || 1));
      markDirty();
    },
  });
  const waitType = h(
    'select',
    {
      class: 'input row-select',
      'aria-label': t.waitFor,
      onchange: () => {
        const id = Number(waitType.value);
        draft.waitFor = id
          ? {
              noteTypeId: id,
              days: Math.max(1, Math.floor(Number(waitDays.value) || PRODUCTION_DELAY_DAYS)),
            }
          : null;
        waitDays.disabled = !draft.waitFor;
        markDirty();
      },
    },
    h('option', { value: '' }, t.waitNone),
    waitTypes.map((nt) =>
      h('option', { value: String(nt.id), selected: draft.waitFor?.noteTypeId === nt.id }, nt.name),
    ),
  );
  const unpairedBox = h('p', { class: 'warning small' });
  const waitGroup = listGroup(
    t.waitTitle,
    [
      row({ label: t.waitFor, control: waitType }),
      row({ label: t.waitDays, control: waitDays }),
      // notes added before the setting: link their new cards too (saved setting only)
      original.waitFor &&
        linkRow({
          label: t.waitApply,
          hint: t.waitApplyHint,
          onClick: async () => {
            try {
              const r = await col.applyWaitToExisting(original.id);
              unpairedBox.textContent = r.unpaired
                ? t.waitUnpaired(r.unpairedNotes.join(', '))
                : '';
              toast(t.waitApplied(r.linked, r.unpaired), {
                actionLabel: strings.common.undo,
                onAction: async () => {
                  await col.undo.undo();
                },
              });
            } catch (e) {
              toastError(e);
            }
          },
        }),
    ],
    { footer: t.waitHint },
  );
  waitGroup.append(unpairedBox);

  mount(
    root,
    header,
    h(
      'div',
      { class: 'nt-columns' },
      h('div', null, fieldsBox, tplBox, waitGroup),
      h(
        'div',
        { class: 'editor-preview' },
        h('h2', { class: 'small-heading' }, strings.editor.preview),
        previewHost,
      ),
    ),
  );
  renderAll();
  return root;
}
