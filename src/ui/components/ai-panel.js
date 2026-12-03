/**
 * AI assistant panel (SPEC §11), shown inline after the answer in Study and in
 * the editor, laid out as a chat (common AI chat patterns):
 * - suggestion chips name what the assistant can do (explain, examples, kanji),
 *   so the box is never a blank "ask anything";
 * - the conversation is a thread of bubbles: your messages on the right, the
 *   assistant's on the left with its mark; a typing indicator while it works;
 * - the composer stays at the bottom: Enter sends, Shift+Enter adds a line;
 * - a failed request offers "Try again" instead of a dead end;
 * - each answer has its tools under it: which model answered, regenerate (preset
 *   answers, cached until then), "Read aloud" (the Japanese of the selected
 *   text, else of the whole answer, by Azure, not stored), "Save to note".
 * Preset answers join the conversation, so a follow-up question can refer to them.
 */
import { h, mount, isImeKey } from '../dom.js';
import { strings } from '../../strings/index.js';
import { markdownToHtml } from '../markdown.js';
import { AiError } from '../../services/ai.js';
import { kanjiIn } from '../../core/ai/context.js';
import { answerSpeech } from '../../core/ai/tts.js';
import { LANGUAGES } from '../../core/lang/languages.js';
import { playLoaded, ttsError } from './speak-button.js';
import { toast } from './toast.js';

const t = strings.ai;

/**
 * @typedef {object} AiPanelOptions
 * @property {import('../../services/ai.js').AiService} ai
 * @property {import('../../services/tts.js').TtsService} [tts]  reads answers aloud
 * @property {() => import('../../core/lang/languages.js').StudyLanguage} [studyLanguage]
 *   language of the card's deck (default Japanese)
 * @property {() => import('../../core/ai/context.js').AiContext} getContext  read at each request
 * @property {number | null} noteId   null for an unsaved note (no cache)
 * @property {string[]} fieldNames
 * @property {boolean} [editable]  the fields change while the panel is open (editor)
 * @property {boolean} [leech]  the note is a leech: offer "Improve this card" first
 * @property {boolean} [presets]  show explain / examples / kanji (default true)
 * @property {boolean} [autoImprove]  run "Improve this card" at once (from the leech toast)
 * @property {(fieldIndex: number, html: string) => Promise<void> | void} onSave
 */

/** @param {unknown} e */
function errorText(e) {
  if (e instanceof AiError) return t.errors[e.code] ?? t.errors.failed;
  return t.errors.failed;
}

/**
 * "gemini-3.5-flash-lite" -> "Gemini 3.5 Flash Lite".
 * @param {string} model
 */
export function modelName(model) {
  return model
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Which model answered, and a note when the preferred one did not answer (quota, busy or hung).
 * @param {{model?: string, fallback?: boolean}} res
 */
function modelNote(res) {
  if (!res.model) return null;
  return h(
    'span',
    { class: 'muted small ai-model' },
    res.fallback ? t.answeredByFallback(modelName(res.model)) : modelName(res.model),
  );
}

/** Field names that usually hold extra notes, in order of preference. */
const NOTE_FIELD_RE = [
  /^(notes?|extra|comments?|uwagi|notatki?)$/i,
  /notes?|extra|uwagi/i,
  /^back$/i,
];

/**
 * Default target for "Save to note": a notes-like field, else the last field.
 * @param {string[]} names
 */
export function defaultSaveField(names) {
  for (const re of NOTE_FIELD_RE) {
    const i = names.findIndex((n) => re.test(n.trim()));
    if (i >= 0) return i;
  }
  return Math.max(0, names.length - 1);
}

const SVG = 'http://www.w3.org/2000/svg';

/** Up-arrow send icon. */
export function sendIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'chat-send-icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M12 19V5 M5 12l7-7 7 7');
  svg.append(path);
  return svg;
}

/** Square stop icon (the send button while an answer is written). */
export function stopIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'chat-send-icon');
  const rect = document.createElementNS(SVG, 'rect');
  for (const [k, v] of Object.entries({ x: '7', y: '7', width: '10', height: '10', rx: '2' }))
    rect.setAttribute(k, v);
  svg.append(rect);
  return svg;
}

/** Three bouncing dots while the assistant works. */
/** @param {string} [label]  shown next to the dots (slow answers) */
export function typingIndicator(label) {
  return h(
    'div',
    { class: 'chat-row ai', role: 'status', 'aria-label': label ?? t.thinking },
    h('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, '✦'),
    h('div', { class: 'chat-typing' }, h('span'), h('span'), h('span')),
    label && h('span', { class: 'chat-typing-label muted small' }, label),
  );
}

/**
 * @param {AiPanelOptions} o
 * @returns {HTMLElement}
 */
export function createAiPanel(o) {
  const status = h('p', { class: 'ai-status chat-note', role: 'status', hidden: true });
  const thread = h('div', { class: 'chat-thread ai-thread', 'aria-live': 'polite' });
  const question = h('textarea', {
    class: 'chat-input ai-question',
    rows: 1,
    placeholder: t.askPlaceholder,
    'aria-label': t.ask,
  });
  const sendBtn = h(
    'button',
    { type: 'submit', class: 'chat-send', 'aria-label': t.send, title: t.send },
    sendIcon(),
  );
  const askForm = h('form', { class: 'chat-composer ai-ask' }, question, sendBtn);

  /** Conversation, sent with every question (preset answers included). */
  /** @type {import('../../core/ai/prompt.js').AiTurn[]} */
  let turns = [];
  let busy = false;
  /** What the status line shows, so a connection change only replaces its own message. */
  /** @type {'offline' | 'error' | null} */
  let statusKind = null;
  /** @type {(() => void) | null} */
  let retry = null;

  // the presets of the language studied in the card's deck; "Improve this card" for leeches, first
  const offered = LANGUAGES[o.studyLanguage?.() ?? 'ja'].presets;
  const presetButtons = /** @type {const} */ ([
    'improve',
    'explain',
    'examples',
    'kanji',
    'grammar',
  ]).map((action) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: `chat-chip ${action === 'improve' ? 'chat-chip-accent' : ''}`,
        'data-action': action,
        onclick: () => runPreset(action, false),
      },
      t[action],
    );
    b.hidden =
      action === 'improve'
        ? !o.leech
        : o.presets === false ||
          !offered.includes(action) ||
          // the kanji breakdown only where there are kanji; in the editor the fields can still get some
          (action === 'kanji' && !o.editable && kanjiIn(o.getContext()).length === 0);
    return b;
  });
  const buttons = [...presetButtons, sendBtn];

  /**
   * @param {typeof statusKind} kind
   * @param {string} [text]
   * @param {(() => void) | null} [again]  offers "Try again"
   */
  function setStatus(kind, text = '', again = null) {
    statusKind = kind;
    retry = again;
    status.hidden = kind === null;
    mount(
      status,
      text,
      again &&
        h(
          'button',
          {
            type: 'button',
            class: 'btn-text chat-retry',
            onclick: () => {
              const run = retry;
              setStatus(null);
              run?.();
            },
          },
          t.retry,
        ),
    );
    status.classList.toggle('warning', kind === 'error' || kind === 'offline');
  }

  /** @type {HTMLElement | null} */
  let typing = null;
  /** stops the answer being written @type {AbortController | null} */
  let controller = null;
  function setBusy(/** @type {boolean} */ value) {
    busy = value;
    for (const b of presetButtons) b.disabled = value;
    // while an answer is written, the send button stops it
    controller = value ? new AbortController() : null;
    sendBtn.classList.toggle('stop', value);
    sendBtn.setAttribute('aria-label', value ? t.stop : t.send);
    sendBtn.title = value ? t.stop : t.send;
    sendBtn.replaceChildren(value ? stopIcon() : sendIcon());
    sendBtn.disabled = false;
    typing?.remove();
    typing = null;
    if (value) {
      typing = typingIndicator();
      thread.append(typing);
      scrollToEnd();
    }
  }

  /**
   * The answer as it streams in: a bubble that grows with the text (rendered at
   * most once a frame), replaced by the finished answer with its tools.
   */
  function liveAnswer() {
    /** @type {HTMLElement | null} */
    let row = null;
    /** @type {HTMLElement | null} */
    let body = null;
    // Gemini sends a few large chunks; the text is revealed word by word at a
    // reading pace that speeds up when a lot is waiting, so it still finishes soon
    let target = '';
    let shown = 0;
    let running = false;
    /** @type {HTMLElement | null} */
    let finished = null;
    const later =
      globalThis.requestAnimationFrame ?? ((/** @type {() => void} */ f) => setTimeout(f, 16));
    const instant = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;

    const settle = () => {
      if (!finished) return;
      if (row) row.replaceWith(finished);
      else {
        thread.append(finished);
        scrollToEnd();
      }
      finished = null;
      row = null;
    };
    const step = () => {
      if (!row || !body) return (running = false);
      const left = target.length - shown;
      if (left <= 0 || instant) {
        shown = target.length;
        body.innerHTML = markdownToHtml(target);
        running = false;
        settle();
        return;
      }
      // about 2 characters a frame, faster when far behind; end on a word boundary
      let next = shown + Math.min(left, Math.max(2, Math.ceil(left / 40)));
      const space = target.slice(next).search(/\s/);
      if (space >= 0 && space < 12) next += space;
      shown = Math.min(target.length, next);
      body.innerHTML = markdownToHtml(target.slice(0, shown));
      later(step);
    };
    return {
      /** @param {string} text */
      onText(text) {
        target = text;
        if (!row) {
          typing?.remove();
          typing = null;
          body = h('div', { class: 'ai-answer markdown' });
          row = h(
            'div',
            { class: 'chat-row ai ai-block streaming' },
            h('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, '✦'),
            h('div', { class: 'chat-bubble' }, body),
          );
          thread.append(row);
          scrollToEnd();
        }
        if (running) return;
        running = true;
        later(step);
      },
      /** Put the finished answer where the live one was, once all of it is shown. @param {HTMLElement} done */
      finish(done) {
        finished = done;
        if (!running) settle();
      },
      discard() {
        row?.remove();
        row = null;
        finished = null;
      },
    };
  }

  /** Bring the newest message into view: an answer from its start, the typing dots near the end. */
  function scrollToEnd() {
    const last = thread.lastElementChild;
    const answer = last?.classList.contains('ai-block');
    last?.scrollIntoView?.({ block: answer ? 'start' : 'nearest', behavior: 'smooth' });
  }

  /** navigator.onLine can claim a connection that is not there (iOS); a failed request says so. */
  function showConnection() {
    if (busy) return;
    const online = navigator.onLine;
    for (const b of buttons) b.disabled = !online;
    if (!online) setStatus('offline', t.offline);
    else if (statusKind === 'offline') setStatus(null);
  }

  // the field an answer is saved to by default (the choice is remembered per panel)
  let saveField = defaultSaveField(o.fieldNames);

  /** "Save to note" controls for one answer. @param {string} markdown */
  function saveControls(markdown) {
    const select = h(
      'select',
      { class: 'chat-select', 'aria-label': t.saveTo },
      o.fieldNames.map((name, i) =>
        h('option', { value: String(i), selected: i === saveField }, name),
      ),
    );
    select.addEventListener('change', () => {
      saveField = Number(select.value);
    });
    const button = h(
      'button',
      {
        type: 'button',
        class: 'btn-text',
        onclick: async () => {
          button.disabled = true;
          try {
            await o.onSave(Number(select.value), markdownToHtml(markdown));
          } finally {
            button.disabled = false;
          }
        },
      },
      t.save,
    );
    return h(
      'div',
      { class: 'ai-save' },
      h('label', { class: 'small muted' }, t.saveTo, select),
      button,
    );
  }

  /** Your message. @param {string} text */
  const userBubble = (text) =>
    h('div', { class: 'chat-row user' }, h('div', { class: 'chat-bubble ai-user' }, text));

  // Text selected in an answer: "Read aloud" reads only it. A tap on the button
  // can clear the selection before its click (iOS), so a selection cleared a
  // moment ago still counts.
  /** @type {{body: Element, text: string, clearedAt: number} | null} */
  let picked = null;
  let attached = false;
  const onSelection = () => {
    if (!thread.isConnected) {
      // the panel left the page (next card, other screen)
      if (attached) document.removeEventListener('selectionchange', onSelection);
      return;
    }
    attached = true;
    const sel = document.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    const body = sel?.anchorNode?.parentElement?.closest('.ai-answer') ?? null;
    if (text && body && thread.contains(body)) picked = { body, text, clearedAt: 0 };
    else if (picked && !picked.clearedAt) picked.clearedAt = Date.now();
  };
  if (o.tts?.available) document.addEventListener('selectionchange', onSelection);

  /**
   * The selection in this answer, if any.
   * @param {Element} body
   */
  const selectedIn = (body) =>
    picked && picked.body === body && (!picked.clearedAt || Date.now() - picked.clearedAt < 1000)
      ? picked.text
      : '';

  /**
   * "Read aloud": the study-language text selected in an answer, else of the
   * whole answer; null when there is nothing to read (Japanese: the answer has
   * no Japanese; other languages can always read a selection).
   * @param {string} markdown
   * @param {Element} body
   */
  function readButton(markdown, body) {
    const tts = o.tts;
    const lang = o.studyLanguage?.() ?? 'ja';
    const whole = tts?.available ? answerSpeech(markdown, lang) : null;
    if (!tts?.available || (!whole && lang === 'ja')) return null;
    const b = h(
      'button',
      {
        type: 'button',
        class: 'btn-text',
        title: strings.tts.readAloudHint,
        onclick: async () => {
          const selected = selectedIn(body);
          const item = selected ? answerSpeech(selected, lang, { selected: true }) : whole;
          if (!item) {
            toast(selected ? strings.tts.noJapaneseSelected : strings.tts.selectToRead);
            return;
          }
          b.setAttribute('aria-busy', 'true');
          try {
            await playLoaded(() => tts.speak(item));
          } catch (e) {
            // the browser refused to play (no tap): nothing to tell
            if (e instanceof AiError || /** @type {any} */ (e)?.name !== 'NotAllowedError')
              toast(ttsError(e instanceof AiError ? e.code : 'failed'), { kind: 'error' });
          } finally {
            b.removeAttribute('aria-busy');
          }
        },
      },
      `▶ ${strings.tts.readAloud}`,
    );
    return b;
  }

  /** The assistant's answer with its tools. @param {string} markdown @param {(HTMLElement | null)[]} extra */
  function answerBlock(markdown, extra) {
    const body = h('div', { class: 'ai-answer markdown' });
    body.innerHTML = markdownToHtml(markdown);
    return h(
      'div',
      { class: 'chat-row ai ai-block' },
      h('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, '✦'),
      h(
        'div',
        { class: 'chat-bubble' },
        body,
        h(
          'div',
          { class: 'ai-tools' },
          ...[...extra, readButton(markdown, body)].filter((x) => x !== null),
          saveControls(markdown),
        ),
      ),
    );
  }

  /**
   * @param {'explain' | 'examples' | 'kanji' | 'grammar' | 'improve'} action
   * @param {boolean} regenerate
   */
  async function runPreset(action, regenerate) {
    if (busy) return;
    if (action === 'kanji' && kanjiIn(o.getContext()).length === 0) {
      setStatus('error', t.noKanji);
      return;
    }
    setStatus(null);
    const asked = userBubble(t[action]);
    thread.append(asked);
    setBusy(true);
    const live = liveAnswer();
    try {
      const res = await o.ai.preset(action, o.getContext(), {
        noteId: o.noteId,
        regenerate,
        onText: live.onText,
        signal: controller?.signal,
      });
      // the answer joins the conversation: a follow-up can refer to it
      turns = [...turns, { role: 'user', text: t[action] }, { role: 'model', text: res.markdown }];
      const regen = h(
        'button',
        { type: 'button', class: 'btn-text', onclick: () => runPreset(action, true) },
        t.regenerate,
      );
      setBusy(false);
      live.finish(
        answerBlock(res.markdown, [
          res.cached ? h('span', { class: 'muted small' }, t.cached) : null,
          res.stopped ? h('span', { class: 'muted small' }, t.stopped) : modelNote(res),
          regen,
        ]),
      );
    } catch (e) {
      setBusy(false);
      live.discard();
      asked.remove();
      setStatus('error', errorText(e), () => runPreset(action, regenerate));
    } finally {
      busy = false;
      showConnection();
    }
  }

  async function sendQuestion() {
    const text = question.value.trim();
    if (!text || busy) return;
    setStatus(null);
    const asked = [...turns, { role: /** @type {const} */ ('user'), text }];
    const bubble = userBubble(text);
    thread.append(bubble);
    question.value = '';
    autoGrow();
    setBusy(true);
    const live = liveAnswer();
    try {
      const res = await o.ai.ask(o.getContext(), asked, {
        onText: live.onText,
        signal: controller?.signal,
      });
      turns = [...asked, { role: 'model', text: res.markdown }];
      setBusy(false);
      live.finish(
        answerBlock(res.markdown, [
          res.stopped ? h('span', { class: 'muted small' }, t.stopped) : modelNote(res),
        ]),
      );
    } catch (err) {
      setBusy(false);
      live.discard();
      bubble.remove(); // the unanswered question goes back to the box
      question.value = text;
      autoGrow();
      setStatus('error', errorText(err), () => sendQuestion());
    } finally {
      busy = false;
      showConnection();
    }
  }

  askForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy)
      controller?.abort(); // the button is "Stop" while an answer is written
    else sendQuestion();
  });

  /** The composer grows with its text, up to a few lines. */
  function autoGrow() {
    question.style.height = 'auto';
    question.style.height = `${Math.min(question.scrollHeight, 140)}px`;
  }
  question.addEventListener('input', autoGrow);
  // Enter sends, Shift+Enter adds a line; Ctrl/Cmd+Enter too (it would save the note in the editor)
  question.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isImeKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      askForm.requestSubmit();
    }
  });

  const panel = h(
    'section',
    { class: 'ai-panel chat', 'aria-label': t.title },
    h(
      'div',
      { class: 'chat-header' },
      h('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, '✦'),
      h('strong', null, t.title),
    ),
    thread,
    status,
    h('div', { class: 'chat-chips ai-actions' }, ...presetButtons),
    askForm,
  );

  if (!o.ai.available) {
    for (const b of buttons) b.disabled = true;
    question.disabled = true;
    setStatus('error', t.unavailable);
    return panel;
  }
  showConnection();
  if (o.autoImprove && o.leech) queueMicrotask(() => runPreset('improve', false));
  const onConnection = () => {
    if (panel.isConnected) return showConnection();
    // the panel left the page (next card, other screen)
    window.removeEventListener('online', onConnection);
    window.removeEventListener('offline', onConnection);
  };
  window.addEventListener('online', onConnection);
  window.addEventListener('offline', onConnection);
  return panel;
}
