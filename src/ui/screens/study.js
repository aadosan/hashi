/**
 * Study screen (SPEC §3, §10). Shortcuts: Space/Enter show answer, 1-4 rate,
 * E edit, Ctrl+Z undo, Ctrl+1..4 flag, @ suspend, - bury. After the answer, the
 * AI assistant panel opens below the card (SPEC §11).
 */
import { h, mount, isImeKey } from '../dom.js';
import { strings } from '../../strings/index.js';
import { createStudySession } from '../../services/study.js';
import { cardContent } from '../../services/card-content.js';
import { renderCardView, stopAudio } from '../components/card-view.js';
import { toast, toastError } from '../components/toast.js';
import { freezeBanner } from '../components/freeze-banner.js';
import { formatInterval } from '../format.js';
import { realTime } from '../../core/sched/clock.js';
import { cardKindLabel } from '../../core/model/builtin-notetypes.js';
import { buildContext } from '../../core/ai/context.js';
import { createAiPanel } from '../components/ai-panel.js';
import { speakButton, stopSpeech } from '../components/speak-button.js';
import { pronButton, pronEnabled } from '../components/pron-button.js';
import { closeMic } from '../mic.js';
import { actionOf, keyBadge, withKey } from '../shortcuts.js';
import { finishTutorial, isTutorialDeck } from '../tutorial.js';
import { speechItem } from '../../core/ai/tts.js';
import { buildDeckTree } from '../../core/model/decks.js';
import { deckLanguage } from '../../core/lang/languages.js';

const t = strings.study;
/** @typedef {import('../shortcuts.js').ShortcutAction} ShortcutAction */
/** Shortcut actions that run an assistant preset. */
const PRESETS = /** @type {const} */ ({
  explain: 'explain',
  examples: 'examples',
  kanji: 'kanji',
  grammar: 'grammar',
  improve: 'improve',
});
/** @type {Partial<Record<ShortcutAction, 1 | 2 | 3 | 4>>} */
const RATINGS = { again: 1, hard: 2, good: 3, easy: 4 };

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{deckId?: string}} params
 */
export function studyScreen(app, params) {
  const section = h(
    'section',
    { class: 'screen study' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  start(app, section, params.deckId ? Number(params.deckId) : null).catch(toastError);
  return section;
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {number | null} deckId
 */
async function start(app, section, deckId) {
  const { col } = app;
  // The screen can be left while the session loads; a key handler added after
  // that would never be removed and would answer cards in a second session.
  let left = false;
  section.addEventListener('screen:leave', () => (left = true));
  const settings = await col.getSettings();
  const decks = await col.listDecks();
  const id = deckId ?? settings.lastDeckId;
  if (id === null || !decks.some((d) => d.id === id)) {
    mount(
      section,
      h(
        'div',
        { class: 'empty-state' },
        h('p', null, t.pickDeck),
        h('a', { class: 'btn primary', href: '/', 'data-link': true }, strings.nav.decks),
      ),
    );
    return;
  }
  const session = await createStudySession(col, id);
  const deckName = decks.find((d) => d.id === id)?.name ?? '';
  const tree = buildDeckTree(decks);
  /** The language studied in the current card's deck. */
  const studyLanguage = () =>
    deckLanguage(tree, cur?.card?.deckId ?? id, cardSettings.studyLanguage);
  // the speech model of the deck's language downloads in the background
  {
    const lang = deckLanguage(tree, id, settings.studyLanguage);
    if ((lang === 'pl' || lang === 'ja') && pronEnabled()) app.pron.warm(lang);
  }

  const header = h('div', { class: 'study-header' });
  const cardHost = h('div', { class: 'card-host' });
  const aiHost = h('div', { class: 'ai-host' });
  const bar = h('div', { class: 'answer-bar' });
  const menu = h('details', { class: 'row-menu study-menu' });
  mount(section, header, cardHost, aiHost, bar);
  let aiLanguage = settings.aiLanguage;
  /** Settings as of the card on screen (next() rereads them). */
  let cardSettings = settings;

  /** @type {Awaited<ReturnType<typeof session.current>> | null} */
  let cur = null;
  let showingAnswer = false;
  let shownAt = 0;
  /** @type {ReturnType<typeof renderCardView> | null} */
  let view = null;
  /** @type {ReturnType<typeof cardContent> | null} */
  let content = null;
  /** What the learner typed in the type-answer box of the card on screen (for the assistant). */
  let typedAnswer = '';
  let busy = false;
  /** Pronunciation of the card on screen (answer side). @type {(HTMLElement & {play: () => void}) | null} */
  let speakEl = null;
  /** Pronunciation check of the card on screen (answer side). @type {ReturnType<typeof pronButton>} */
  let pronEl = null;
  /** Speakers + microphone, with the check's result under them. */
  const voiceTools = () => [
    (speakEl || pronEl) && h('div', { class: 'answer-tools' }, speakEl, pronEl?.button),
    pronEl?.panel,
  ];
  /** Answers of this session, for the summary at the end. @type {{rating: number, ms: number}[]} */
  const tally = [];
  /** The deck offered after this one is done (N / Enter goes there). @type {string | null} */
  let nextDeckHref = null;

  const countsEl = (
    /** @type {{new: number, learn: number, review: number}} */ c,
    /** @type {string | undefined} */ kind,
  ) =>
    h(
      'span',
      { class: 'deck-counts' },
      h('span', { class: `count new ${kind === 'new' ? 'current' : ''}` }, c.new),
      h('span', { class: `count learn ${kind === 'learn' ? 'current' : ''}` }, c.learn),
      h('span', { class: `count due ${kind === 'review' ? 'current' : ''}` }, c.review),
    );

  async function next() {
    showingAnswer = false;
    typedAnswer = '';
    nextDeckHref = null;
    cur = await session.current();
    const s = await col.getSettings();
    cardSettings = s;
    aiLanguage = s.aiLanguage;
    aiHost.replaceChildren();
    speakEl = null;
    pronEl = null;
    stopSpeech();
    closeMic();
    mount(
      header,
      h('a', { class: 'btn btn-text', href: '/', 'data-link': true }, `‹ ${t.deckBackToList}`),
      h('span', { class: 'study-deck' }, deckName),
      countsEl(cur.counts, cur.card ? cur.kind : undefined),
      cur.card && menu,
    );
    if (!cur.card) {
      stopAudio();
      cardHost.replaceChildren();
      const info = await col.freezeInfo();
      const nextIn =
        !cur.frozen && cur.nextLearningStudy !== null && cur.nextLearningStudy !== undefined
          ? formatInterval(realTime(cur.nextLearningStudy, s.freezePeriods, col.now()) - col.now())
          : null;
      if (cur.frozen) {
        mount(
          bar,
          h(
            'div',
            { class: 'done' },
            freezeBanner(app, info, () => next().catch(toastError)),
          ),
        );
        return;
      }
      const done = doneView(tally, nextIn);
      mount(bar, done);
      // the last review of the day clears it for the streak
      app.streak
        .check()
        .then(async (marked) => {
          if (marked) toast(strings.streak.dayDone((await app.streak.info()).current));
        })
        .catch((e) => console.warn('[streak]', e));
      // the practice deck of a new user has done its job (ui/tutorial.js)
      if (isTutorialDeck(id))
        finishTutorial(col)
          .then(() => toast(strings.guide.tutorial.removed))
          .catch(toastError);
      // finding the next deck counts the whole collection: the button comes when ready
      col
        .nextDeckToStudy(id)
        .then((following) => {
          if (!following || !done.isConnected) return;
          nextDeckHref = `/study/${following.id}`;
          done.querySelector('.done-actions .btn')?.classList.remove('primary');
          done.querySelector('.done-actions')?.prepend(
            h(
              'a',
              {
                class: 'btn primary',
                href: nextDeckHref,
                'data-link': true,
                title: withKey(
                  t.nextDeck(following.name.split('::').at(-1) ?? following.name),
                  'nextDeck',
                ),
              },
              t.nextDeck(following.name.split('::').at(-1) ?? following.name),
            ),
          );
        })
        .catch(toastError);
      return;
    }
    const { card, note, noteType, deck } = cur;
    content = cardContent({
      card,
      note: /** @type {any} */ (note),
      noteType: /** @type {any} */ (noteType),
      deckName: deck?.name ?? '',
    });
    for (const w of content.warnings) console.warn(`[card ${card.id}] ${w}`);
    view = renderCardView(cardHost, {
      html: content.question,
      css: content.css,
      ord: content.ord,
      av: content.questionAv,
      autoplay: s.audioAutoplay,
      resolveMedia: app.media.urlFor,
      onTypeEnter: () => showAnswer(),
    });
    renderMenu();
    mount(
      bar,
      h('button', { class: 'btn primary wide', onclick: () => showAnswer() }, t.showAnswer),
    );
    shownAt = performance.now();
    view.focusInput();
  }

  function showAnswer() {
    // busy: the next card is loading and `cur` / `content` are still the old card's
    if (!cur?.card || !content || showingAnswer || busy) return;
    showingAnswer = true;
    const s = cardSettings;
    const typed = view?.typedAnswer() ?? '';
    typedAnswer = typed;
    const a = content.answer(typed);
    view = renderCardView(cardHost, {
      html: a.html,
      css: content.css,
      ord: content.ord,
      av: a.av,
      autoplay: s.audioAutoplay,
      resolveMedia: app.media.urlFor,
    });
    // jump to the answer separator, like Anki
    cardHost.shadowRoot?.getElementById('answer')?.scrollIntoView({ block: 'start' });
    // pronunciation of the card in its deck's language (Azure), next to the assistant
    const item =
      cur.note && cur.noteType
        ? speechItem(
            cur.noteType.fields.map((f) => f.name),
            cur.note.fields,
            studyLanguage(),
          )
        : null;
    speakEl = item
      ? /** @type {any} */ (speakButton({ tts: app.tts, getItem: () => item, keys: true }))
      : null;
    const speaker = speakEl;
    pronEl = item
      ? pronButton({
          pron: app.pron,
          tts: app.tts,
          item,
          refSlot: () => /** @type {any} */ (speaker)?.lastSlot?.() ?? 'f',
        })
      : null;
    mount(
      aiHost,
      h(
        'div',
        { class: 'answer-tools' },
        speakEl,
        pronEl?.button,
        h(
          'button',
          {
            type: 'button',
            class: 'ai-toggle',
            onclick: openAi,
            title: withKey(strings.ai.open, 'ai'),
          },
          h('span', { class: 'ai-toggle-icon', 'aria-hidden': 'true' }, '✦'),
          strings.ai.open,
          keyBadge('ai'),
        ),
      ),
      pronEl?.panel,
    );
    const iv = cur.intervals;
    const labels = [t.again, t.hard, t.good, t.easy];
    mount(
      bar,
      h(
        'div',
        { class: 'rating-buttons' },
        labels.map((label, i) =>
          h(
            'button',
            {
              class: `btn rate rate-${i + 1}`,
              onclick: () => rate(/** @type {1|2|3|4} */ (i + 1)),
            },
            h(
              'span',
              { class: 'rate-ivl' },
              iv
                ? formatInterval(
                    iv[/** @type {1|2|3|4} */ (i + 1)] - /** @type {number} */ (cur?.studyNow),
                  )
                : '',
            ),
            h('span', null, label),
          ),
        ),
      ),
    );
  }

  /** The assistant's question box, when its panel is open. */
  const aiQuestion = () =>
    /** @type {HTMLElement | null} */ (aiHost.querySelector('.ai-panel textarea, .ai-panel input'));

  /**
   * Runs an assistant preset from the keyboard, opening the panel first.
   * @param {string} action
   */
  function aiPreset(action) {
    if (!aiHost.querySelector('.ai-panel')) openAi();
    const chip = /** @type {HTMLButtonElement | null} */ (
      aiHost.querySelector(`.ai-panel [data-action="${action}"]`)
    );
    if (chip && !chip.hidden && !chip.disabled) chip.click();
  }

  /** AI panel for the card on screen (answer side). */
  function openAi() {
    if (!cur?.card) return;
    const { note, noteType, deck } = cur;
    if (!note || !noteType) return;
    const typeAnswer = content?.typeAnswer ?? null;
    const fieldNames = noteType.fields.map((f) => f.name);
    mount(
      aiHost,
      ...voiceTools(),
      createAiPanel({
        ai: app.ai,
        tts: app.tts,
        studyLanguage,
        noteId: note.id,
        leech: note.tags.includes('leech'),
        fieldNames,
        getContext: () =>
          buildContext({
            deck: deck?.name ?? deckName,
            kind: cardKindLabel(noteType),
            fieldNames,
            fieldValues: note.fields,
            language: aiLanguage,
            study: studyLanguage(),
            katakana: cardSettings.aiKatakana,
            typeAnswer: typeAnswer && { ...typeAnswer, typed: typedAnswer },
          }),
        onSave: async (i, html) => {
          const latest = (await col.getNote(note.id)) ?? note;
          const fields = [...latest.fields];
          fields[i] = fields[i] ? `${fields[i]}<br><br>${html}` : html;
          await col.updateNote(note.id, { fields });
          await session.reload();
          toast(strings.ai.savedTo(fieldNames[i]), {
            actionLabel: strings.common.undo,
            onAction: async () => {
              await col.undo.undo();
              await session.reload();
            },
          });
        },
      }),
    );
    for (const action of /** @type {(keyof typeof PRESETS)[]} */ (Object.keys(PRESETS))) {
      const chip = aiHost.querySelector(`.ai-panel [data-action="${action}"]`);
      if (!chip) continue;
      chip.setAttribute('title', withKey(chip.textContent ?? '', action));
      const badge = keyBadge(action);
      if (badge) chip.append(badge);
    }
  }

  /** @param {1 | 2 | 3 | 4} rating */
  async function rate(rating) {
    if (!cur?.card || !showingAnswer || busy) return;
    busy = true;
    try {
      const res = await session.answer(
        cur.card,
        rating,
        Math.min(performance.now() - shownAt, 60_000),
      );
      tally.push({ rating, ms: Math.min(performance.now() - shownAt, 60_000) });
      if (res.leech) {
        const noteId = cur.card.noteId;
        toast(t.leech, {
          actionLabel: strings.ai.improveAction,
          onAction: () => app.navigate(`/edit/${noteId}?improve=1`),
          timeout: 10000,
        });
      }
      await next();
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }

  async function undoLast() {
    if (busy) return;
    busy = true;
    try {
      const entry = await session.undoLast();
      // the summary counts answers; undoing a suspend or a flag removes none
      if (entry?.kind === 'answer') tally.pop();
      toast(entry ? t.undone(entry.label) : t.nothingToUndo);
      await next();
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }

  /** @param {'suspend' | 'bury' | 'buryNote' | 'deleteNote'} action */
  async function act(action) {
    if (!cur?.card || busy) return;
    busy = true;
    const message = {
      suspend: t.suspended,
      bury: t.buried,
      buryNote: t.buried,
      deleteNote: t.noteDeleted,
    }[action];
    try {
      await session.act(action, cur.card);
      toast(message, {
        actionLabel: strings.common.undo,
        onAction: undoLast,
      });
      await next();
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }

  /** @param {0 | 1 | 2 | 3 | 4} flag */
  async function setFlag(flag) {
    if (!cur?.card || busy) return;
    busy = true;
    try {
      const card = cur.card;
      await session.flag(card, flag);
      // the same card stays on screen (session.current() may put another one first)
      if (cur?.card?.id === card.id)
        cur = { ...cur, card: { ...card, flag: card.flag === flag ? 0 : flag } };
      renderMenu();
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }

  function renderMenu() {
    if (!cur?.card) return;
    const flag = cur.card.flag;
    mount(
      menu,
      h('summary', { class: 'icon-btn', 'aria-label': strings.common.more }, '⋯'),
      h(
        'div',
        { class: 'menu' },
        h(
          'button',
          { onclick: () => app.navigate(`/edit/${cur?.card?.noteId}`) },
          `${strings.common.edit}  (E)`,
        ),
        h('button', { onclick: () => undoLast() }, `${strings.common.undo}  (Ctrl+Z)`),
        h('button', { onclick: () => act('suspend') }, `${t.suspend}  (@)`),
        h('button', { onclick: () => act('bury') }, `${t.bury}  (-)`),
        h('button', { onclick: () => act('buryNote') }, t.buryNote),
        h(
          'button',
          { class: 'danger-text', onclick: () => act('deleteNote') },
          `${t.deleteNote}  (Ctrl+Del)`,
        ),
        h(
          'div',
          { class: 'flag-row', role: 'group', 'aria-label': t.flag },
          t.flags.slice(1).map((name, i) =>
            h(
              'button',
              {
                class: `flag-btn flag-${i + 1} ${flag === i + 1 ? 'active' : ''}`,
                title: `${name} (Ctrl+${i + 1})`,
                onclick: () => setFlag(/** @type {1|2|3|4} */ (i + 1)),
              },
              '⚑',
            ),
          ),
        ),
      ),
    );
  }

  /** @param {ShortcutAction} action */
  function runShortcut(action) {
    const preset = PRESETS[/** @type {keyof typeof PRESETS} */ (action)];
    if (action === 'nextDeck') {
      if (!cur?.card && nextDeckHref) app.navigate(nextDeckHref);
    } else if (action === 'showAnswer') {
      if (!showingAnswer) showAnswer();
      else rate(3);
    } else if (action === 'edit') {
      if (cur?.card) app.navigate(`/edit/${cur.card.noteId}`);
    } else if (action === 'suspend' || action === 'bury') {
      act(action);
    } else if (!showingAnswer) {
      // the rest acts on the answer side
    } else if (RATINGS[action]) {
      rate(RATINGS[action]);
    } else if (action === 'voiceF' || action === 'voiceM') {
      speakEl?.play(action === 'voiceM' ? 'm' : 'f');
    } else if (action === 'pron') {
      pronEl?.check();
    } else if (action === 'ai') {
      // open the assistant; again: type a question
      if (aiHost.querySelector('.ai-panel')) aiQuestion()?.focus();
      else openAi();
    } else if (preset) {
      aiPreset(preset);
    }
  }

  /** @param {KeyboardEvent} e */
  const onKey = (e) => {
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest('input, textarea, select, [contenteditable="true"], .ai-panel')
    )
      return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoLast();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      act('deleteNote');
    } else if (e.ctrlKey && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      setFlag(/** @type {1|2|3|4} */ (Number(e.key)));
    } else if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    } else if (e.key === 'Enter' && !isImeKey(e)) {
      // fixed: show the answer, Good, or the next deck when done
      e.preventDefault();
      if (!cur?.card) {
        if (nextDeckHref) app.navigate(nextDeckHref);
      } else if (!showingAnswer) showAnswer();
      else rate(3);
    } else {
      const action = actionOf(e);
      if (!action) return;
      e.preventDefault();
      runShortcut(action);
    }
  };
  if (left) return;
  document.addEventListener('keydown', onKey);
  section.addEventListener('screen:leave', () => {
    document.removeEventListener('keydown', onKey);
    stopAudio();
    stopSpeech();
    closeMic();
  });
  // close the ⋯ menu after any action in it
  menu.addEventListener('click', (e) => {
    if (/** @type {HTMLElement} */ (e.target).closest('.menu button')) menu.open = false;
  });

  await next();
}

/**
 * End of a session: what was done (cards, time, share remembered, ratings),
 * and when learning cards come back. The next deck is added when it is known.
 * @param {{rating: number, ms: number}[]} tally
 * @param {string | null} nextIn
 */
function doneView(tally, nextIn) {
  const n = tally.length;
  const minutes = Math.max(1, Math.round(tally.reduce((sum, a) => sum + a.ms, 0) / 60_000));
  const remembered = n ? Math.round((tally.filter((a) => a.rating > 1).length / n) * 100) : 0;
  const ratings = [t.again, t.hard, t.good, t.easy];
  return h(
    'div',
    { class: 'done' },
    h('div', { class: 'done-mark', 'aria-hidden': 'true' }, '✓'),
    h('h2', null, t.doneTitle),
    h('p', { class: 'muted' }, t.doneBody),
    n > 0 &&
      h(
        'div',
        { class: 'done-stats' },
        h('div', null, h('strong', null, String(n)), h('span', null, t.summaryCards)),
        h('div', null, h('strong', null, `${minutes} min`), h('span', null, t.summaryTime)),
        h('div', null, h('strong', null, `${remembered}%`), h('span', null, t.summaryRemembered)),
      ),
    n > 0 &&
      h(
        'div',
        { class: 'done-ratings' },
        ratings.map((label, i) =>
          h(
            'span',
            { class: `done-rating rate-${i + 1}` },
            `${label} ${tally.filter((a) => a.rating === i + 1).length}`,
          ),
        ),
      ),
    nextIn && h('p', { class: 'muted small' }, t.comeBack(nextIn)),
    h(
      'div',
      { class: 'done-actions' },
      h('a', { class: 'btn primary', href: '/', 'data-link': true }, t.allDecks),
    ),
  );
}
