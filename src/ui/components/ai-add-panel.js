/**
 * "Add with AI" panel on the Add screen: describe one or more words, phrases or
 * grammar points; the model picks an existing deck and a card type for each,
 * fills the fields and the place. The suggestions sit in a carousel (one per
 * slide, scroll-snapped: arrows and swipe animate) with a preview of every card
 * they will create: review and edit each, then save or discard it, or all.
 *
 * The conversation then goes on, like a chat: ask for changes ("use kanji in the
 * second one"), more items, or questions. Each request sends the suggestions as
 * they are now (with your edits, without what was saved or discarded); the model
 * answers with the updated list and a short message. Nothing is saved without
 * pressing Save.
 */
import { h, mount, debounce, isImeKey } from '../dom.js';
import { strings } from '../../strings/index.js';
import { toast } from './toast.js';
import { renderCardView } from './card-view.js';
import { cardContent } from '../../services/card-content.js';
import { cardType } from '../../core/ai/card-types.js';
import { MAX_ADD_TURNS, MAX_ITEMS } from '../../core/ai/add-card.js';
import { sendIcon, typingIndicator } from './ai-panel.js';

const t = strings.aiAdd;

/** @typedef {import('../../core/ai/add-card.js').AddSuggestion} AddSuggestion */
/** @typedef {import('../../core/ai/add-card.js').AddTurn} AddTurn */
/** @typedef {{deck: import('../../core/model/types.js').Deck, cardTypes: import('../../core/ai/card-types.js').CardType[]}} DeckChoice */
/** @typedef {{el: HTMLElement, current: AddSuggestion, save: () => Promise<boolean>, refresh: () => void}} QueueItem */

/**
 * @param {import('../../app/context.js').AppContext} app
 */
export function aiAddPanel(app) {
  /**
   * A pill composer: auto-growing text, Enter sends, Shift+Enter adds a line.
   * @param {string} placeholder @param {string} label @param {() => void} send
   */
  function composer(placeholder, label, send) {
    const box = /** @type {HTMLTextAreaElement} */ (
      h('textarea', { class: 'chat-input', rows: '1', placeholder, 'aria-label': label })
    );
    const grow = () => {
      box.style.height = 'auto';
      box.style.height = `${Math.min(box.scrollHeight, 140)}px`;
    };
    box.addEventListener('input', grow);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isImeKey(e)) {
        e.preventDefault();
        e.stopPropagation(); // Ctrl+Enter would save the note in the editor
        send();
      }
    });
    const button = /** @type {HTMLButtonElement} */ (
      h(
        'button',
        { type: 'button', class: 'chat-send', 'aria-label': label, title: label, onclick: send },
        sendIcon(),
      )
    );
    const el = h('div', { class: 'chat-composer' }, box, button);
    return { el, box, button, grow };
  }

  const hint = h('p', { class: 'muted small' }, app.ai.available ? t.hint : t.unavailable);
  const first = composer(t.placeholder, t.suggest, () => ask());
  const input = first.box;
  const askButton = first.button;
  askButton.disabled = !app.ai.available;
  // no deck marked for it yet: say so before the user writes anything
  if (app.ai.available)
    app.aiAdd
      .offeredDecks()
      .then((n) => {
        if (n > 0) return;
        hint.textContent = t.errors.no_decks;
        askButton.disabled = true;
      })
      .catch(() => {});
  const status = h('div');
  const track = h('div', { class: 'ai-add-track' });
  const header = h('div', { class: 'actions-row ai-add-header' });
  const counter = h('span', { class: 'muted small' });
  const log = h('div', { class: 'chat-thread', 'aria-live': 'polite' });
  const follow = composer(t.followPlaceholder, t.followLabel, () => followUp());
  const followInput = follow.box;
  const followButton = follow.button;
  const restart = h(
    'button',
    { type: 'button', class: 'btn-text', onclick: () => startOver() },
    t.newConversation,
  );
  // below the carousel: the conversation and the composer for changes
  const chat = h(
    'div',
    { class: 'ai-add-chat', hidden: true },
    log,
    follow.el,
    h(
      'div',
      { class: 'ai-add-restart' },
      h(
        'button',
        { type: 'button', class: 'btn-text', onclick: () => remove([...queue]) },
        t.discardAll,
      ),
      restart,
    ),
  );

  /** Back to an empty description box (the suggestions on screen go away). */
  function startOver() {
    for (const q of queue) q.el.remove();
    queue = [];
    conv = null;
    mount(log);
    mount(status);
    updateHeader();
    chat.hidden = true;
    first.el.hidden = false;
    hint.hidden = false;
    input.focus();
  }
  /** suggestions still on screen @type {QueueItem[]} */
  let queue = [];
  /** slide shown */
  let active = 0;
  /** the conversation: first input and the turns after it @type {{input: string, turns: AddTurn[], decks: DeckChoice[]} | null} */
  let conv = null;

  const undoTimes = (/** @type {number} */ n) => async () => {
    for (let i = 0; i < n; i++) await app.col.undo.undo();
  };

  // ----- carousel -----

  /** Scroll to a slide (animated). @param {number} i @param {boolean} [instant] */
  function go(i, instant = false) {
    if (!queue.length) return;
    active = Math.max(0, Math.min(i, queue.length - 1));
    track.scrollTo({
      left: active * track.clientWidth,
      behavior: instant ? 'auto' : 'smooth',
    });
    updateCounter();
  }

  function updateCounter() {
    counter.textContent = queue.length > 1 ? t.position(active + 1, queue.length) : '';
  }

  // swipes and scrolling keep `active` in sync with the visible slide
  track.addEventListener(
    'scroll',
    debounce(() => {
      if (!track.clientWidth) return;
      active = Math.round(track.scrollLeft / track.clientWidth);
      updateCounter();
    }, 60),
  );

  function updateHeader() {
    active = Math.min(active, Math.max(0, queue.length - 1));
    updateCounter();
    const arrow = (
      /** @type {string} */ label,
      /** @type {string} */ text,
      /** @type {number} */ to,
    ) =>
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-small',
          'aria-label': label,
          onclick: () => go(active + to),
        },
        text,
      );
    mount(
      header,
      queue.length > 1 && [
        arrow(t.previous, '‹', -1),
        counter,
        arrow(t.next, '›', 1),
        h('span', { class: 'spacer' }),
        h(
          'button',
          { type: 'button', class: 'btn btn-small primary', onclick: saveAll },
          t.saveAll,
        ),
      ],
    );
  }

  /** @param {QueueItem[]} items */
  function remove(items) {
    const before = queue.indexOf(items[0]);
    for (const item of items) item.el.remove();
    queue = queue.filter((q) => !items.includes(q));
    // after saving or discarding, the next slide moves in (same index)
    if (before >= 0 && before < active) active--;
    updateHeader();
    go(active, true);
    // the next suggestions' Sort and position depend on what was just saved
    for (const q of queue) q.refresh();
  }

  /** Replace the carousel with the model's (updated) list. @param {AddSuggestion[]} suggestions @param {DeckChoice[]} decks */
  function showSuggestions(suggestions, decks) {
    for (const q of queue) q.el.remove();
    queue = suggestions.map((s) => suggestionCard(s, decks));
    for (const q of queue) track.append(q.el);
    updateHeader();
    requestAnimationFrame(() => go(Math.min(active, queue.length - 1), true));
  }

  async function saveAll() {
    let saved = 0;
    for (const item of [...queue]) if (await item.save()) saved++;
    if (saved)
      toast(t.savedAll(saved), { actionLabel: strings.common.undo, onAction: undoTimes(saved) });
  }

  // ----- conversation -----

  /** @param {'user' | 'ai'} who @param {string} text */
  function addToLog(who, text) {
    if (!text) return;
    log.append(
      h(
        'div',
        { class: `chat-row ${who}` },
        who === 'ai' && h('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, '✦'),
        h('div', { class: 'chat-bubble' }, text),
      ),
    );
    log.scrollTop = log.scrollHeight;
  }

  /** @type {HTMLElement | null} */
  let typing = null;
  /** @param {boolean} on */
  function setTyping(on) {
    typing?.remove();
    // a suggestion takes a few seconds: say so next to the dots
    typing = on ? typingIndicator(t.thinking) : null;
    if (typing) {
      log.append(typing);
      log.scrollTop = log.scrollHeight;
    }
  }

  /** The suggestions as they are now, as the model's last turn. */
  const currentTurn = (/** @type {string} */ message) =>
    /** @type {AddTurn} */ ({
      role: 'model',
      text: JSON.stringify({ items: queue.map((q) => q.current), message }),
    });

  /** @param {unknown} e @param {() => void} again */
  function showError(e, again) {
    const code = /** @type {any} */ (e)?.code ?? /** @type {any} */ (e)?.message;
    mount(
      status,
      h(
        'p',
        { class: 'chat-note danger-text' },
        t.errors[code] ?? t.errors.failed,
        h(
          'button',
          {
            type: 'button',
            class: 'btn-text chat-retry',
            onclick: () => {
              mount(status);
              again();
            },
          },
          strings.ai.retry,
        ),
      ),
    );
  }

  async function ask() {
    const text = input.value.trim();
    if (!text) return;
    askButton.disabled = true;
    mount(status);
    // a new description starts a new conversation
    mount(log);
    addToLog('user', text);
    first.el.hidden = true;
    hint.hidden = true;
    // the conversation shows at once (the question and the dots); the box for
    // changes comes with the suggestions
    chat.hidden = false;
    chat.classList.add('pending');
    setTyping(true);
    input.value = '';
    first.grow();
    try {
      const { suggestions, message, decks, dropped } = await app.aiAdd.suggest(text);
      setTyping(false);
      conv = { input: text, turns: [], decks };
      chat.classList.remove('pending');
      chat.hidden = false;
      addToLog('ai', message || t.suggested(suggestions.length));
      if (dropped) addToLog('ai', t.dropped(MAX_ITEMS, dropped));
      active = 0;
      showSuggestions(suggestions, decks);
      conv.turns.push(currentTurn(message));
    } catch (e) {
      setTyping(false);
      chat.classList.remove('pending');
      mount(log);
      first.el.hidden = false;
      hint.hidden = false;
      chat.hidden = conv === null;
      input.value = text; // the description goes back to the box
      first.grow();
      showError(e, () => ask());
    } finally {
      askButton.disabled = !app.ai.available;
    }
  }

  async function followUp() {
    const text = followInput.value.trim();
    if (!text || !conv) return;
    if (conv.turns.length + 2 > MAX_ADD_TURNS) {
      addToLog('ai', t.tooLong);
      return;
    }
    // the model sees the suggestions as they are now (edits, saved ones gone)
    const last = /** @type {any} */ (JSON.parse(conv.turns.at(-1)?.text ?? '{}'));
    const turns = [
      ...conv.turns.slice(0, -1),
      currentTurn(last.message ?? ''),
      /** @type {AddTurn} */ ({ role: 'user', text }),
    ];
    followButton.disabled = true;
    followInput.value = '';
    follow.grow();
    mount(status);
    addToLog('user', text);
    setTyping(true);
    try {
      const { suggestions, message, decks, dropped } = await app.aiAdd.suggest(conv.input, turns);
      setTyping(false);
      conv.decks = decks;
      conv.turns = turns;
      // a question alone may come back with the same list: keep the slides then
      const same = JSON.stringify(suggestions) === JSON.stringify(queue.map((q) => q.current));
      if (!same) showSuggestions(suggestions, decks);
      conv.turns.push(currentTurn(message));
      addToLog('ai', message || t.updated(suggestions.length));
      if (dropped) addToLog('ai', t.dropped(MAX_ITEMS, dropped));
    } catch (e) {
      setTyping(false);
      log.lastElementChild?.remove(); // the unanswered request goes back to the box
      followInput.value = text;
      follow.grow();
      showError(e, () => followUp());
    } finally {
      followButton.disabled = false;
    }
  }
  // ----- one suggestion -----

  /**
   * One suggestion (a slide), editable, with a preview of its cards.
   * @param {AddSuggestion} s
   * @param {DeckChoice[]} decks
   * @returns {QueueItem}
   */
  function suggestionCard(s, decks) {
    const current = { ...s, fields: { ...s.fields } };
    const placement = h('div', { class: 'ai-add-placement muted small' });
    const previews = h('div', { class: 'ai-add-previews' });
    const typeBox = h('label', { class: 'field-label' });
    const fieldsBox = h('div', { class: 'ai-add-fields' });
    /** which side each preview shows @type {Map<number, boolean>} */
    const backs = new Map();

    const refresh = debounce(async () => {
      try {
        const p = await app.aiAdd.plan(current);
        mount(
          placement,
          h('p', null, t.atEnd),
          p.items.length > 1 &&
            h(
              'p',
              { class: 'ai-add-delay' },
              t.productionBefore(p.sortProduction),
              h('input', {
                class: 'input input-small delay-input',
                type: 'number',
                min: 0,
                max: 365,
                step: 1,
                value: String(p.productionDays),
                'aria-label': t.productionDays,
                onchange: (/** @type {Event} */ e) => {
                  const v = Number(/** @type {HTMLInputElement} */ (e.target).value);
                  if (Number.isFinite(v) && v >= 0) current.productionDays = Math.floor(v);
                },
              }),
              t.productionAfter,
            ),
          p.warnings.map((w) =>
            h(
              'p',
              { class: 'danger-text' },
              w.startsWith('duplicate:') ? t.duplicateIn(w.slice(10)) : (t.warnings[w] ?? w),
            ),
          ),
        );
        mount(
          previews,
          p.items.map((it, i) => preview(it, i, p.items.length)),
        );
      } catch (e) {
        mount(previews);
        mount(
          placement,
          h('p', { class: 'danger-text' }, t.errors[/** @type {any} */ (e)?.message] ?? String(e)),
        );
      }
    }, 200);

    /**
     * Front or back of one card to be created.
     * @param {{noteType: import('../../core/model/types.js').NoteType, fields: string[], tags: string[]}} it
     * @param {number} i
     * @param {number} count
     */
    function preview(it, i, count) {
      const host = h('div', { class: 'preview-host' });
      const back = backs.get(i) ?? false;
      const content = cardContent({
        card: { id: 0, ord: 0, flag: 0 },
        note: { fields: it.fields, tags: it.tags },
        noteType: it.noteType,
        deckName: current.deck,
      });
      const side = back ? content.answer('') : { html: content.question, av: content.questionAv };
      renderCardView(host, {
        html: side.html,
        css: content.css,
        ord: 0,
        av: side.av,
        autoplay: false,
        resolveMedia: app.media.urlFor,
      });
      const tab = (/** @type {boolean} */ b, /** @type {string} */ label) =>
        h(
          'button',
          {
            type: 'button',
            class: `tab ${back === b ? 'active' : ''}`,
            onclick: () => {
              backs.set(i, b);
              refresh();
            },
          },
          label,
        );
      return h(
        'div',
        { class: 'ai-add-preview' },
        h(
          'div',
          { class: 'tabs' },
          h(
            'span',
            { class: 'muted small' },
            count > 1 ? (i === 0 ? t.recognition : t.productionCard) : t.card,
          ),
          tab(false, strings.editor.front),
          tab(true, strings.editor.back),
        ),
        host,
      );
    }

    /** Card type picker and fields for the current deck and type. */
    function renderTypeAndFields() {
      const choice = decks.find((d) => d.deck.name === current.deck);
      const allowed = choice?.cardTypes ?? [];
      if (!allowed.some((c) => c.id === current.cardType) && allowed[0])
        current.cardType = allowed[0].id;
      mount(
        typeBox,
        t.cardType,
        h(
          'select',
          {
            class: 'input',
            onchange: (/** @type {Event} */ e) => {
              current.cardType = /** @type {HTMLSelectElement} */ (e.target).value;
              renderTypeAndFields();
              refresh();
            },
          },
          allowed.map((c) =>
            h('option', { value: c.id, selected: c.id === current.cardType }, c.label),
          ),
        ),
      );
      const type = cardType(current.cardType);
      mount(
        fieldsBox,
        (type?.fields ?? []).map((name) => {
          const input = /** @type {HTMLInputElement} */ (
            h('input', {
              class: 'input',
              value: current.fields[name] ?? '',
              oninput: (/** @type {Event} */ e) => {
                current.fields[name] = /** @type {HTMLInputElement} */ (e.target).value;
                refresh();
              },
            })
          );
          return h('label', { class: 'field-label' }, name, input);
        }),
      );
    }

    const deckSelect = h(
      'select',
      {
        class: 'input',
        onchange: (/** @type {Event} */ e) => {
          current.deck = /** @type {HTMLSelectElement} */ (e.target).value;
          renderTypeAndFields();
          refresh();
        },
      },
      decks.map((d) =>
        h('option', { value: d.deck.name, selected: d.deck.name === s.deck }, d.deck.name),
      ),
    );

    /** Save this suggestion; false when it failed (it stays in the carousel). */
    async function save() {
      saveButton.disabled = true;
      try {
        await app.aiAdd.save(current);
        remove([item]);
        return true;
      } catch (e) {
        saveButton.disabled = false;
        toast(t.errors[/** @type {any} */ (e)?.message] ?? String(e), { kind: 'error' });
        return false;
      }
    }

    const saveButton = h(
      'button',
      {
        type: 'button',
        class: 'btn primary',
        onclick: async () => {
          if (await save())
            toast(
              t.saved(
                current.fields[cardType(current.cardType)?.main ?? 'Japanese'] ?? '',
                current.deck,
              ),
              {
                actionLabel: strings.common.undo,
                onAction: undoTimes(1),
              },
            );
        },
      },
      t.save,
    );
    const el = h(
      'div',
      { class: 'ai-add-item' },
      h('p', { class: 'muted small' }, s.reason),
      s.duplicate && h('p', { class: 'danger-text' }, t.aiDuplicate(s.duplicate)),
      h(
        'div',
        { class: 'pickers' },
        h('label', { class: 'field-label' }, t.deck, deckSelect),
        typeBox,
      ),
      fieldsBox,
      placement,
      previews,
      h(
        'div',
        { class: 'actions-row' },
        h('button', { type: 'button', class: 'btn', onclick: () => remove([item]) }, t.discard),
        h('span', { class: 'spacer' }),
        saveButton,
      ),
    );
    /** @type {QueueItem} */
    const item = { el: /** @type {HTMLElement} */ (el), current, save, refresh };
    renderTypeAndFields();
    refresh();
    return item;
  }

  return h(
    'details',
    { class: 'ai-add' },
    h('summary', null, t.title),
    hint,
    first.el,
    status,
    header,
    track,
    chat,
  );
}
