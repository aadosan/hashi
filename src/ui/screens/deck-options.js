/**
 * Preset editor (SPEC §1), reached two ways:
 * - /presets/:id from the Presets screen: which decks use the preset, its
 *   options, and rename / clone / delete;
 * - /options/:deckId from a deck's menu: the preset this deck uses (switchable)
 *   and its options, with a note that they apply to every deck sharing it.
 * The three main controls come first, everything else is under Advanced.
 * Grouped rows with a sticky Save bar.
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { DEFAULT_CONFIG_ID } from '../../core/model/defaults.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog, promptDialog } from '../components/confirm.js';
import {
  listGroup,
  row,
  switchRow,
  linkRow,
  segmented,
  numberInput,
} from '../components/form-rows.js';
import { formatDate } from '../format.js';
import { MIN_REVIEWS_TO_OPTIMIZE } from '../../core/sched/optimize.js';
import { buildDeckTree } from '../../core/model/decks.js';
import { deckLanguage, STUDY_LANGUAGES } from '../../core/lang/languages.js';

/** @typedef {import('../../core/lang/languages.js').StudyLanguage} StudyLanguage */

const t = strings.decks;
const p = strings.presets;

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{deckId?: string}} params
 */
export function deckOptionsScreen(app, params) {
  return screen(app, { deckId: Number(params.deckId) });
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{id?: string}} params
 */
export function presetScreen(app, params) {
  return screen(app, { configId: Number(params.id) });
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {{deckId?: number, configId?: number}} target
 */
function screen(app, target) {
  const section = h(
    'section',
    { class: 'screen deck-options' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  const render = () => build(app, section, target, render).catch(toastError);
  render();
  return section;
}

/** @param {string} name */
const deckLabel = (name) => name.replaceAll('::', ' › ');

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {{deckId?: number, configId?: number}} target
 * @param {() => void} rerender
 */
async function build(app, section, target, rerender) {
  const { col } = app;
  const snap = await col.snapshot();
  const deck = target.deckId ? snap.decks.find((d) => d.id === target.deckId) : undefined;
  if (target.deckId && !deck) return app.navigate('/');
  const cfg = deck ? await col.deckConfig(deck.id) : await col.getPreset(target.configId ?? -1);
  if (!cfg) return app.navigate('/presets');
  const presets = await col.listPresets();
  const usage = snap.decks.filter((d) => d.configId === cfg.id).length;
  const backHref = deck ? '/' : '/presets';
  const back = () => app.navigate(backHref);

  /** @param {string} message @param {() => Promise<unknown>} fn @param {() => void} [after] */
  const run = async (message, fn, after = rerender) => {
    try {
      await fn();
      after();
      toast(message, {
        actionLabel: strings.common.undo,
        onAction: async () => {
          await col.undo.undo();
          rerender();
        },
      });
    } catch (err) {
      toastError(err);
    }
  };

  /** @param {string} id @param {string} label @param {number} value @param {Record<string, number>} range @param {string} [hint] */
  const numberRow = (id, label, value, range, hint) =>
    row({
      label,
      hint,
      id: `opt-${id}`,
      control: numberInput({ id: `opt-${id}`, name: id, label, value, ...range }),
    });
  /** @param {string} id @param {string} label @param {string[]} steps */
  const stepsRow = (id, label, steps) =>
    row({
      label,
      hint: t.stepsHint,
      id: `opt-${id}`,
      control: h('input', {
        class: 'input row-input wide',
        id: `opt-${id}`,
        name: id,
        value: steps.join(' '),
        autocapitalize: 'off',
        spellcheck: false,
      }),
    });

  // ----- which preset (deck entry) / which decks (preset entry) -----
  let scopeGroup;
  /** @type {HTMLElement | false} */
  let languageGroup = false;
  if (deck) {
    const presetSelect = h(
      'select',
      {
        class: 'input row-select',
        'aria-label': t.presetSelect,
        onchange: async (/** @type {Event} */ e) => {
          try {
            await col.setDeckPreset(
              deck.id,
              Number(/** @type {HTMLSelectElement} */ (e.target).value),
            );
            rerender();
          } catch (err) {
            toastError(err);
          }
        },
      },
      presets.map((x) =>
        h(
          'option',
          { value: String(x.id), selected: x.id === cfg.id },
          t.presetOption(x.name, x.usage),
        ),
      ),
    );
    scopeGroup = listGroup(
      t.groupPreset,
      [
        row({ label: t.presetSelect, control: presetSelect, stacked: true }),
        usage > 1 &&
          linkRow({
            label: t.separatePreset,
            onClick: async () => {
              await col.separatePreset(deck.id);
              rerender();
            },
          }),
        linkRow({ label: p.editPreset(cfg.name), href: `/presets/${cfg.id}` }),
      ],
      { footer: p.sharedNote(usage) },
    );
    // the language this deck would have without its own: the parent's or Settings'
    const { studyLanguage } = await col.getSettings();
    const others = snap.decks.map((d) => (d.id === deck.id ? { ...d, language: undefined } : d));
    const inherited = deckLanguage(buildDeckTree(others), deck.id, studyLanguage);
    const names = strings.settings.studyLanguages;
    languageGroup = listGroup(
      t.groupLanguage,
      [
        row({
          label: t.language,
          stacked: true,
          control: h(
            'select',
            {
              class: 'input row-select',
              'aria-label': t.language,
              onchange: (/** @type {Event} */ e) => {
                const v = /** @type {HTMLSelectElement} */ (e.target).value;
                run(strings.decks.saved, () =>
                  col.setDeckLanguage(deck.id, v ? /** @type {StudyLanguage} */ (v) : null),
                );
              },
            },
            h(
              'option',
              { value: '', selected: !deck.language },
              t.languageInherit(names[inherited]),
            ),
            STUDY_LANGUAGES.map((l) =>
              h('option', { value: l, selected: deck.language === l }, names[l]),
            ),
          ),
        }),
        row({
          label: t.aiRole,
          hint: t.aiRoleHint,
          stacked: true,
          control: h(
            'select',
            {
              class: 'input row-select',
              'aria-label': t.aiRole,
              onchange: (/** @type {Event} */ e) => {
                const v = /** @type {HTMLSelectElement} */ (e.target).value;
                run(strings.decks.saved, () =>
                  col.setDeckAiRole(deck.id, v === 'none' ? null : /** @type {any} */ (v)),
                );
              },
            },
            /** @type {const} */ (['none', 'all', 'vocab', 'phrase', 'grammar']).map((r) =>
              h('option', { value: r, selected: (deck.aiRole ?? 'none') === r }, t.aiRoles[r]),
            ),
          ),
        }),
      ],
      { footer: t.languageHint },
    );
  } else {
    scopeGroup = listGroup(
      p.decksGroup,
      [...snap.decks]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((d) =>
          switchRow({
            label: deckLabel(d.name),
            checked: d.configId === cfg.id,
            // decks leave Default by choosing another preset
            disabled: cfg.id === DEFAULT_CONFIG_ID && d.configId === cfg.id,
            onChange: (on) =>
              run(on ? p.assigned : p.unassigned, () =>
                col.setDeckPreset(d.id, on ? cfg.id : DEFAULT_CONFIG_ID),
              ),
          }),
        ),
      { footer: cfg.id === DEFAULT_CONFIG_ID ? p.defaultNote : p.decksNote },
    );
  }

  // ----- rename / clone / delete (preset entry) -----
  const actionsGroup =
    !deck &&
    listGroup(null, [
      linkRow({
        label: p.renamePreset,
        onClick: async () => {
          const name = await promptDialog(p.renamePreset, { value: cfg.name });
          if (name !== null) run(p.renamed, () => col.renamePreset(cfg.id, name));
        },
      }),
      linkRow({
        label: p.clone,
        onClick: async () => {
          const name = await promptDialog(p.name, { value: p.copyName(cfg.name) });
          if (name === null) return;
          try {
            const id = await col.addPreset(name, cfg.id);
            toast(p.added);
            app.navigate(`/presets/${id}`);
          } catch (err) {
            toastError(err);
          }
        },
      }),
      cfg.id !== DEFAULT_CONFIG_ID &&
        linkRow({
          label: t.deletePreset,
          danger: true,
          onClick: async () => {
            const ok = await confirmDialog(t.deletePresetConfirm(cfg.name, usage), {
              confirmLabel: strings.common.delete,
              danger: true,
            });
            if (ok) run(t.presetDeleted(usage), () => col.deletePreset(cfg.id), back);
          },
        }),
    ]);

  const form = h(
    'form',
    {
      class: 'options-form',
      onsubmit: async (/** @type {Event} */ e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const steps = (/** @type {string} */ k) =>
          String(fd.get(k) ?? '')
            .split(/\s+/)
            .filter(Boolean);
        const bad = [...steps('learningSteps'), ...steps('relearningSteps')].find(
          (s) => !/^\d+(\.\d+)?[mhd]$/.test(s),
        );
        if (bad) return toastError(new Error(`${t.stepsHint} ("${bad}")`));
        try {
          await col.updatePreset(cfg.id, {
            desiredRetention: Math.min(0.99, Math.max(0.7, Number(fd.get('desiredRetention')))),
            newPerDay: Math.max(0, Math.floor(Number(fd.get('newPerDay')))),
            newPerWeekday:
              fd.get('newPerWeekdayOn') === 'on'
                ? t.weekdays.map((_, i) => Math.max(0, Math.floor(Number(fd.get(`newDay${i}`)))))
                : null,
            reviewsPerDay: Math.max(0, Math.floor(Number(fd.get('reviewsPerDay')))),
            learningSteps: steps('learningSteps'),
            relearningSteps: steps('relearningSteps'),
            maximumInterval: Math.max(1, Math.floor(Number(fd.get('maximumInterval')))),
            buryNew: fd.get('buryNew') === 'on',
            buryReviews: fd.get('buryReviews') === 'on',
            leechThreshold: Math.max(0, Math.floor(Number(fd.get('leechThreshold')))),
            easyDays: t.weekdays.map((_, i) => Number(fd.get(`easyDay${i}`) ?? 1)),
            easyDaysNewCards: fd.get('easyDaysNewCards') === 'on',
            fsrsAutoOptimize: fd.get('fsrsAutoOptimize') === 'on',
          });
          toast(t.saved);
          back();
        } catch (err) {
          toastError(err);
        }
      },
    },
    listGroup(
      t.groupMain,
      [
        numberRow(
          'desiredRetention',
          t.desiredRetention,
          cfg.desiredRetention,
          { min: 0.7, max: 0.99, step: 0.01 },
          t.retentionHint,
        ),
        newCardsRows(cfg),
        numberRow('reviewsPerDay', t.reviewsPerDay, cfg.reviewsPerDay, {
          min: 0,
          max: 99999,
          step: 1,
        }),
      ],
      { footer: usage > 1 && p.sharedNote(usage) },
    ),
    h(
      'details',
      { class: 'advanced-groups' },
      h('summary', { class: 'group-disclosure' }, strings.common.advanced),
      listGroup(t.groupLearning, [
        stepsRow('learningSteps', t.learningSteps, cfg.learningSteps),
        stepsRow('relearningSteps', t.relearningSteps, cfg.relearningSteps),
        numberRow('maximumInterval', t.maximumInterval, cfg.maximumInterval, { min: 1, step: 1 }),
      ]),
      listGroup(t.groupLapses, [
        numberRow('leechThreshold', t.leechThreshold, cfg.leechThreshold, { min: 0, step: 1 }),
        switchRow({ label: t.buryNew, name: 'buryNew', checked: cfg.buryNew }),
        switchRow({ label: t.buryReviews, name: 'buryReviews', checked: cfg.buryReviews }),
      ]),
      easyDaysGroup(cfg.easyDays, cfg.easyDaysNewCards ?? false),
      fsrsGroup(app, cfg, rerender),
    ),
    !deck && scopeGroup,
    actionsGroup,
    h(
      'div',
      { class: 'save-bar' },
      h('button', { type: 'button', class: 'btn', onclick: back }, strings.common.cancel),
      h('button', { class: 'btn primary' }, strings.common.save),
    ),
  );

  mount(
    section,
    h(
      'div',
      { class: 'screen-header' },
      h(
        'a',
        { class: 'btn btn-text back-link', href: backHref, 'data-link': true },
        `‹ ${deck ? strings.decks.title : p.title}`,
      ),
      h('h1', null, deck ? deck.name.split('::').at(-1) : cfg.name),
      h(
        'p',
        { class: 'muted small screen-subtitle' },
        deck ? p.deckSubtitle(cfg.name) : p.presetSubtitle(usage),
      ),
    ),
    deck && scopeGroup,
    languageGroup,
    form,
  );
}

/**
 * New cards a day: one number, or one per weekday (Monday first) behind a switch.
 * @param {import('../../core/model/types.js').DeckConfig} cfg
 */
function newCardsRows(cfg) {
  const perDay = cfg.newPerWeekday?.length === 7 ? cfg.newPerWeekday : null;
  const range = { min: 0, max: 9999, step: 1 };
  const single = row({
    label: t.newPerDay,
    id: 'opt-newPerDay',
    control: numberInput({
      id: 'opt-newPerDay',
      name: 'newPerDay',
      label: t.newPerDay,
      value: cfg.newPerDay,
      ...range,
    }),
  });
  const days = h(
    'div',
    { class: 'weekday-grid' },
    t.weekdays.map((day, i) =>
      h(
        'label',
        { class: 'weekday-cell' },
        h('span', null, t.weekdaysShort[i]),
        numberInput({
          name: `newDay${i}`,
          label: day,
          value: perDay ? perDay[i] : cfg.newPerDay,
          ...range,
        }),
      ),
    ),
  );
  const daysRow = row({ label: t.newPerWeekdayLabel, control: days, stacked: true });
  const show = (/** @type {boolean} */ on) => {
    single.hidden = on;
    daysRow.hidden = !on;
  };
  show(perDay !== null);
  return [
    single,
    switchRow({
      label: t.newPerWeekday,
      hint: t.newPerWeekdayHint,
      name: 'newPerWeekdayOn',
      checked: perDay !== null,
      onChange: show,
    }),
    daysRow,
  ];
}

/**
 * Easy days: one level per weekday, Monday first (Anki easy_days_percentages).
 * @param {number[] | undefined} easyDays
 * @param {boolean} newCards  easy days also cut the new-card limit
 */
function easyDaysGroup(easyDays, newCards) {
  /** @type {[string, string][]} */
  const levels = [
    ['1', t.easyDayLevels.normal],
    ['0.5', t.easyDayLevels.reduced],
    ['0', t.easyDayLevels.minimum],
  ];
  return listGroup(
    t.easyDays,
    [
      t.weekdays.map((day, i) => {
        const value = easyDays?.length === 7 ? easyDays[i] : 1;
        // Anki: exactly 1 is normal, exactly 0 minimum, anything else reduced
        const current = value === 1 ? '1' : value === 0 ? '0' : '0.5';
        return row({
          label: day,
          control: segmented({ label: day, name: `easyDay${i}`, options: levels, value: current }),
        });
      }),
      switchRow({ label: t.easyDaysNewCards, name: 'easyDaysNewCards', checked: newCards }),
    ],
    { footer: t.easyDaysHint, class: 'easy-days' },
  );
}

/**
 * FSRS parameters of a preset: status, "Optimize now", automatic monthly
 * optimization (saved with the form) and reset to the defaults.
 * @param {import('../../app/context.js').AppContext} app
 * @param {import('../../core/model/types.js').DeckConfig} cfg
 * @param {() => void} rerender
 */
function fsrsGroup(app, cfg, rerender) {
  const o = strings.optimize;
  const pct = (/** @type {number} */ x) => `${(x * 100).toFixed(2)}%`;
  const status = cfg.fsrsParams
    ? o.optimized(cfg.fsrsFit ? pct(cfg.fsrsFit.rmse) : '?', cfg.fsrsFit?.reviews ?? 0)
    : o.defaults;
  const optimizeButton = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-small',
      disabled: !app.account,
      onclick: async () => {
        optimizeButton.disabled = true;
        optimizeButton.textContent = o.running;
        try {
          const r = await app.optimizer.optimizePreset(cfg.id);
          if (r.status === 'updated') {
            rerender();
            toast(o.updated(pct(r.previousRmse), pct(r.rmse), r.cards), {
              actionLabel: strings.common.undo,
              onAction: async () => {
                await app.col.undo.undo();
                rerender();
              },
              timeout: 8000,
            });
          } else if (r.status === 'kept') {
            toast(o.kept(pct(r.rmse), pct(r.previousRmse)));
          } else {
            toast(o.notEnough(r.reviews, MIN_REVIEWS_TO_OPTIMIZE));
          }
        } catch (err) {
          const code = /** @type {any} */ (err)?.code;
          toast(code === 'offline' ? o.offline : o.failed(String(code ?? err)), { kind: 'error' });
        } finally {
          optimizeButton.disabled = false;
          optimizeButton.textContent = o.optimizeNow;
        }
      },
    },
    o.optimizeNow,
  );
  return listGroup(
    o.title,
    [
      row({
        label: status,
        hint: cfg.fsrsOptimizedAt ? o.lastCheck(formatDate(cfg.fsrsOptimizedAt)) : undefined,
        control: optimizeButton,
      }),
      switchRow({
        label: o.auto,
        name: 'fsrsAutoOptimize',
        checked: cfg.fsrsAutoOptimize !== false,
      }),
      cfg.fsrsParams &&
        linkRow({
          label: o.reset,
          onClick: async () => {
            const ok = await confirmDialog(o.resetConfirm, { confirmLabel: o.reset });
            if (!ok) return;
            try {
              await app.optimizer.resetPreset(cfg.id);
              rerender();
              toast(o.resetDone, {
                actionLabel: strings.common.undo,
                onAction: async () => {
                  await app.col.undo.undo();
                  rerender();
                },
              });
            } catch (err) {
              toastError(err);
            }
          },
        }),
    ],
    { footer: o.hint, class: 'fsrs-params' },
  );
}
