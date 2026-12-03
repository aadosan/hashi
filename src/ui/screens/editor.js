/**
 * Add / Edit screen (SPEC §5): deck, card kind, fields, tags, live preview.
 * Ctrl+Enter saves. Ctrl+Shift+C inserts the next cloze, Ctrl+Alt+Shift+C the same number.
 */
import { h, mount, debounce, readPref, writePref } from '../dom.js';
import { strings } from '../../strings/index.js';
import { CARD_KINDS, cardKindLabel } from '../../core/model/builtin-notetypes.js';
import { requiredOrds } from '../../core/cardgen/generate.js';
import { clozeNumbersInFields } from '../../core/template/cloze.js';
import { cardContent } from '../../services/card-content.js';
import { createFieldEditor, createToolbar } from '../components/field-editor.js';
import { createTagEditor } from '../components/tag-editor.js';
import { renderCardView } from '../components/card-view.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog } from '../components/confirm.js';
import { createAiPanel } from '../components/ai-panel.js';
import { speakButton } from '../components/speak-button.js';
import { speechItem } from '../../core/ai/tts.js';
import { buildDeckTree } from '../../core/model/decks.js';
import { deckLanguage } from '../../core/lang/languages.js';
import { aiAddPanel } from '../components/ai-add-panel.js';
import { listGroup, row, linkRow } from '../components/form-rows.js';
import { buildContext } from '../../core/ai/context.js';
import { forgetLibraryView } from './library.js';

const t = strings.editor;

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{noteId?: string}} params
 */
export function editorScreen(app, params) {
  const section = h(
    'section',
    { class: 'screen editor' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  build(app, section, params.noteId ? Number(params.noteId) : null).catch(toastError);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {number | null} noteId
 */
async function build(app, section, noteId) {
  const { col } = app;
  const [decks, noteTypes, settings] = await Promise.all([
    col.listDecks(),
    col.listNoteTypes(),
    col.getSettings(),
  ]);
  const editing = noteId !== null;
  const note = editing ? await col.getNote(noteId) : undefined;
  if (editing && !note) {
    mount(section, h('p', null, t.notFound));
    return;
  }
  const existingCards = editing ? await col.cardsOfNote(/** @type {number} */ (noteId)) : [];
  const sortedDecks = [...decks].sort((a, b) => a.name.localeCompare(b.name));
  const tree = buildDeckTree(decks);
  /** The language studied in the chosen deck. */
  const studyLanguage = () => deckLanguage(tree, Number(deckSelect.value), settings.studyLanguage);

  // ----- deck and kind pickers -----
  const initialDeck = existingCards[0]?.deckId ?? settings.lastDeckId ?? sortedDecks[0]?.id;
  const deckSelect = h(
    'select',
    { class: 'input row-select', 'aria-label': t.deck },
    sortedDecks.map((d) =>
      h('option', { value: String(d.id), selected: d.id === initialDeck }, d.name),
    ),
  );

  const stock = CARD_KINDS.map((k) =>
    noteTypes.find((nt) => nt.stockKind === k.stockKind && cardKindLabel(nt) === k.label),
  ).filter(Boolean);
  const custom = noteTypes
    .filter((nt) => !stock.includes(nt))
    .sort((a, b) => a.name.localeCompare(b.name));
  let ntId = note?.noteTypeId ?? readPref('lastNoteTypeId', stock[0]?.id ?? noteTypes[0].id);
  if (!noteTypes.some((nt) => nt.id === ntId)) ntId = noteTypes[0].id;
  const kindSelect = h(
    'select',
    { class: 'input row-select', 'aria-label': t.cardKind, disabled: editing },
    stock.map((nt) =>
      h(
        'option',
        { value: String(nt?.id), selected: nt?.id === ntId },
        cardKindLabel(/** @type {any} */ (nt)),
      ),
    ),
    custom.length > 0 &&
      h(
        'optgroup',
        { label: t.custom },
        custom.map((nt) =>
          h('option', { value: String(nt.id), selected: nt.id === ntId }, nt.name),
        ),
      ),
  );

  // ----- fields -----
  const fieldsBox = h('div', { class: 'fields' });
  const tagEditor = createTagEditor({
    tags: note?.tags ?? readPref('lastTags', []),
    suggestions: await col.allTags(),
    onChange: () => refreshPreview(),
  });
  const dupWarning = h('p', { class: 'warning small', hidden: true }, t.duplicate);
  const message = h('p', { class: 'warning small', hidden: true });
  const previewHost = h('div', { class: 'preview-host' });
  // AI assistant (SPEC §11), rebuilt with the fields when the card kind changes
  const aiBox = h('div');
  // from the leech toast in Study: open the assistant and ask it to improve the card
  const autoImprove = new URLSearchParams(location.search).has('improve');
  const aiSection = h(
    'details',
    { class: 'advanced-groups ai-section', open: !!note?.tags.includes('leech') },
    h('summary', null, strings.ai.title),
    aiBox,
  );
  const previewTabs = h('div', { class: 'preview-tabs', role: 'tablist' });
  // what saving does, in words: "Add 2 cards" and which ones (AnkiHub's Add window study)
  const saveButton = h(
    'button',
    { type: 'button', class: 'btn primary', onclick: () => save() },
    editing ? t.saveChanges : t.addButton(0),
  );
  const willCreate = h('span', { class: 'will-create' });

  /** @type {import('../components/field-editor.js').FieldEditor[]} */
  let editors = [];
  /** @type {import('../components/field-editor.js').FieldEditor | null} */
  let activeEditor = null;
  let previewCard = 0;
  let previewBack = false;

  const currentType = () =>
    /** @type {import('../../core/model/types.js').NoteType} */ (
      noteTypes.find((nt) => nt.id === ntId)
    );
  const values = () => editors.map((e) => e.getValue());

  function buildFields(/** @type {string[]} */ initial) {
    const nt = currentType();
    editors = nt.fields.map((f, i) =>
      createFieldEditor({
        name: f.name,
        value: initial[i] ?? '',
        sticky: !!f.sticky,
        onStickyChange: (sticky) => {
          f.sticky = sticky;
          col.setFieldSticky(nt.id, i, sticky).catch(toastError);
        },
        onInput: () => {
          refreshPreview();
          if (i === 0) checkDuplicate();
        },
        onFocus: (ed) => {
          activeEditor = ed;
        },
        resolveMedia: app.media.urlFor,
      }),
    );
    mount(
      fieldsBox,
      editors.map((e) => e.el),
    );
    activeEditor = editors[0] ?? null;
    const fieldNames = nt.fields.map((f) => f.name);
    mount(
      aiBox,
      createAiPanel({
        ai: app.ai,
        tts: app.tts,
        studyLanguage,
        noteId,
        fieldNames,
        editable: true,
        leech: !!note?.tags.includes('leech'),
        autoImprove,
        getContext: () =>
          buildContext({
            deck: sortedDecks.find((d) => d.id === Number(deckSelect.value))?.name ?? '',
            kind: cardKindLabel(nt),
            fieldNames,
            fieldValues: values(),
            language: settings.aiLanguage,
            study: studyLanguage(),
            katakana: settings.aiKatakana,
          }),
        // appended in the editor; saved with the note
        onSave: (i, html) => {
          const ed = editors[i];
          const old = ed.getValue();
          ed.setValue(old ? `${old}<br><br>${html}` : html);
          refreshPreview();
          toast(strings.ai.savedTo(fieldNames[i]));
        },
      }),
    );
    previewCard = 0;
    refreshPreview();
    checkDuplicate();
  }

  const checkDuplicate = debounce(async () => {
    const dups = await col.findDuplicates(ntId, values()[0] ?? '', noteId ?? undefined);
    dupWarning.hidden = dups.length === 0;
  }, 300);

  const refreshPreview = debounce(() => {
    const nt = currentType();
    const fields = values();
    const tags = tagEditor.getTags();
    let ords = requiredOrds(nt, fields, tags);
    const cardName = (/** @type {number} */ o) =>
      nt.kind === 'cloze' ? `Cloze ${o + 1}` : (nt.templates[o]?.name ?? t.previewCard(o + 1));
    if (!editing) {
      saveButton.textContent = t.addButton(ords.length);
      willCreate.textContent = ords.length
        ? t.willCreate(ords.map(cardName).join(', '))
        : t.nothingYet;
    }
    if (ords.length === 0) ords = [0];
    if (!ords.includes(previewCard)) previewCard = ords[0];
    const deckName = sortedDecks.find((d) => d.id === Number(deckSelect.value))?.name ?? '';
    mount(
      previewTabs,
      ords.map((o) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tab ${o === previewCard ? 'active' : ''}`,
            'aria-selected': String(o === previewCard),
            onclick: () => {
              previewCard = o;
              refreshPreview();
            },
          },
          t.previewCard(o + 1),
        ),
      ),
      h('span', { class: 'spacer' }),
      h(
        'button',
        {
          type: 'button',
          class: `tab ${!previewBack ? 'active' : ''}`,
          onclick: () => {
            previewBack = false;
            refreshPreview();
          },
        },
        t.front,
      ),
      h(
        'button',
        {
          type: 'button',
          class: `tab ${previewBack ? 'active' : ''}`,
          onclick: () => {
            previewBack = true;
            refreshPreview();
          },
        },
        t.back,
      ),
    );
    const content = cardContent({
      card: { id: 0, ord: previewCard, flag: 0 },
      note: { fields, tags },
      noteType: nt,
      deckName,
    });
    // nothing typed yet: a quiet hint instead of Anki's red "front is blank"
    const blank = fields.every((f) => !f.replace(/<[^>]*>|&nbsp;|\s/g, ''));
    const side = blank
      ? { html: `<p style="opacity:.55;font-size:.9em">${t.nothingYet}</p>`, av: [] }
      : previewBack
        ? content.answer('')
        : { html: content.question, av: content.questionAv };
    renderCardView(previewHost, {
      html: side.html,
      css: content.css,
      ord: previewCard,
      av: side.av,
      autoplay: false,
      resolveMedia: app.media.urlFor,
    });
  }, 200);

  // ----- cloze shortcuts -----
  /** @param {boolean} sameNumber */
  function insertCloze(sameNumber) {
    const ed = activeEditor ?? editors[0];
    if (!ed) return;
    const nums = clozeNumbersInFields(values());
    const max = nums.size ? Math.max(...nums) : 0;
    const n = sameNumber ? Math.max(1, max) : max + 1;
    const sel = ed.selectedHtml();
    ed.insertHtml(`{{c${n}::${sel}}}`);
    if (!sel) ed.caretBack(2); // empty cloze: type the answer inside
    refreshPreview();
  }

  // ----- save -----
  async function save() {
    message.hidden = true;
    const fields = values();
    const tags = tagEditor.getTags();
    const deckId = Number(deckSelect.value);
    const nt = currentType();
    try {
      if (!editing) {
        const res = await col.addNote({ deckId, noteTypeId: ntId, fields, tags });
        if (!res) {
          message.textContent = nt.kind === 'cloze' ? t.noCloze : t.emptyFront;
          message.hidden = false;
          return;
        }
        writePref('lastNoteTypeId', ntId);
        writePref('lastTags', tags);
        toast(t.added(res.cardCount), {
          actionLabel: strings.common.undo,
          onAction: async () => {
            await col.undo.undo();
            toast(strings.study.undone(t.addTitle));
          },
        });
        nt.fields.forEach((f, i) => {
          if (!f.sticky) editors[i].setValue('');
        });
        editors[0]?.focus();
        refreshPreview();
        checkDuplicate();
      } else {
        const res = await col.updateNote(/** @type {number} */ (noteId), { fields, tags });
        const toMove = existingCards.filter((c) => c.deckId !== deckId).map((c) => c.id);
        if (toMove.length) await col.moveCards(toMove, deckId);
        const notes = [t.saved];
        if (res.added) notes.push(t.newCards(res.added));
        if (res.nowEmpty.length) notes.push(t.nowEmpty(res.nowEmpty.map((o) => o + 1).join(', ')));
        toast(notes.join(' '));
        history.length > 1 ? history.back() : app.navigate('/library');
      }
    } catch (e) {
      toastError(e);
    }
  }

  async function deleteNote() {
    if (
      !(await confirmDialog(`${t.deleteNote}?`, {
        confirmLabel: strings.common.delete,
        danger: true,
      }))
    )
      return;
    await col.deleteNotes([/** @type {number} */ (noteId)]);
    toast(t.noteDeleted, { actionLabel: strings.common.undo, onAction: () => col.undo.undo() });
    history.length > 1 ? history.back() : app.navigate('/library');
  }

  kindSelect.addEventListener('change', () => {
    const old = values();
    ntId = Number(kindSelect.value);
    buildFields(old);
  });
  deckSelect.addEventListener('change', refreshPreview);

  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      save();
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      insertCloze(e.altKey);
    }
  };
  document.addEventListener('keydown', onKey);
  section.addEventListener('screen:leave', () => {
    document.removeEventListener('keydown', onKey);
    // back to the Library keeps its filters; anywhere else starts it fresh
    if (location.pathname !== '/library') forgetLibraryView();
  });

  const toolbar = createToolbar(
    () => activeEditor,
    () => insertCloze(false),
  );

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, editing ? t.editTitle : t.addTitle)),
    !editing && aiAddPanel(app),
    h(
      'div',
      { class: 'editor-grid' },
      h(
        'div',
        { class: 'editor-main' },
        listGroup(
          null,
          [
            row({ label: t.cardKind, control: kindSelect }),
            row({ label: t.deck, control: deckSelect }),
          ],
          { footer: !editing && willCreate },
        ),
        listGroup(t.fields, [toolbar, fieldsBox, dupWarning], { class: 'editor-fields' }),
        h('div', { class: 'group-card editor-tags' }, tagEditor.el),
        // adding has its assistant in "Add with AI" above; editing gets this one
        editing && aiSection,
        message,
        listGroup(null, [
          linkRow({ label: t.manageNoteTypes, href: `/note-types/${ntId}` }),
          editing && linkRow({ label: t.deleteNote, danger: true, onClick: deleteNote }),
        ]),
        h(
          'div',
          { class: 'save-bar editor-save' },
          h('span', { class: 'muted small save-hint' }, t.saveHint),
          saveButton,
        ),
      ),
      h(
        'div',
        { class: 'editor-preview' },
        h(
          'div',
          { class: 'preview-head' },
          h('h2', { class: 'group-title' }, t.preview),
          // pronunciation of the fields as they are now, in the deck's language
          speakButton({
            tts: app.tts,
            getItem: () =>
              speechItem(
                currentType().fields.map((f) => f.name),
                values(),
                studyLanguage(),
              ),
          }),
        ),
        previewTabs,
        previewHost,
      ),
    ),
  );
  buildFields(note?.fields ?? []);
  editors[0]?.focus();
}
