/**
 * Settings (SPEC §12): theme, default preset (retention + daily limits),
 * freeze time, notifications, audio, AI language, import budget, and a dev-only reset.
 * Grouped rows: label and hint on the left, the control on the right; changes
 * save as they are made.
 */
import { h, mount, readPref, writePref } from '../dom.js';
import { strings, uiLanguage, UI_LANGUAGES, saveUiLanguage } from '../../strings/index.js';
import { DEFAULT_DECK_ID } from '../../core/model/defaults.js';
import { FreezeError } from '../../core/sched/freeze.js';
import { toast, toastError } from '../components/toast.js';
import { confirmDialog } from '../components/confirm.js';
import { reminderSettings } from '../components/reminder-settings.js';
import { shortcutSettings } from '../components/shortcut-settings.js';
import { hasKeyboard } from '../shortcuts.js';
import { resetGuides } from '../guides.js';
import { applyGlass, glassLevel, saveGlass } from '../../app/glass.js';
import {
  listGroup,
  row,
  switchRow,
  linkRow,
  segmented,
  numberInput,
} from '../components/form-rows.js';
import { formatDateTime, toDateInput, fromDateInput } from '../format.js';
import { DEFAULT_ROLLOVER_HOUR } from '../../core/sched/day.js';
import { AI_MODEL_CHOICES } from '../../core/ai/models.js';
import { voiceSample } from '../../core/ai/tts.js';
import { LANGUAGES, offersKatakana, STUDY_LANGUAGES } from '../../core/lang/languages.js';
import { setUpLanguage } from '../../services/language-setup.js';
import { playLoaded, ttsError } from '../components/speak-button.js';
import { pronEnabled } from '../components/pron-button.js';
import { AiError } from '../../services/ai.js';
import {
  deviceSpeechAvailable,
  deviceVoiceKey,
  deviceVoices,
  pickDeviceVoice,
  speakOnDevice,
  unlockDeviceSpeech,
} from '../device-speech.js';

const t = strings.settings;
const f = strings.freeze;

/** "polski" -> "Polski" (deck names; other scripts unchanged) @param {string} s */
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** @param {import('../../app/context.js').AppContext} app */
export function settingsScreen(app) {
  const section = h(
    'section',
    { class: 'screen settings' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  const render = () => build(app, section, render).catch(toastError);
  render();
  return section;
}

/**
 * @param {string} label
 * @param {[string, string][]} options
 * @param {string} value
 * @param {(v: string) => void} onChange
 */
const select = (label, options, value, onChange) =>
  h(
    'select',
    {
      class: 'input row-select',
      'aria-label': label,
      onchange: (/** @type {Event} */ e) =>
        onChange(/** @type {HTMLSelectElement} */ (e.target).value),
    },
    options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)),
  );

/**
 * IANA zones for the time zone picker, with the current one even if this browser
 * does not list it.
 * @param {string} current
 * @returns {[string, string][]}
 */
function timeZones(current) {
  const zones = new Set(Intl.supportedValuesOf?.('timeZone') ?? []);
  zones.add(current);
  return [...zones].sort().map((z) => [z, z.replaceAll('_', ' ')]);
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 * @param {() => void} rerender
 */
async function build(app, section, rerender) {
  const { col } = app;
  const [s, cfg, info, decks] = await Promise.all([
    col.getSettings(),
    col.deckConfig(DEFAULT_DECK_ID),
    col.freezeInfo(),
    col.listDecks(),
  ]);
  // languages in use: the collection's and the ones decks set; voices are shown for these
  const languages = STUDY_LANGUAGES.filter(
    (l) => l === s.studyLanguage || decks.some((d) => d.language === l),
  );
  /** @param {string} label @param {import('../../core/lang/languages.js').StudyLanguage} lang */
  const inLanguage = (label, lang) =>
    languages.length > 1 ? t.voiceIn(label, t.studyLanguages[lang]) : label;

  // the collection's zone; this device's until one is set (col.ensureTimeZone)
  const zone = s.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  /** @param {Partial<import('../../services/settings.js').Settings>} patch */
  const saveSettings = async (patch) => {
    try {
      await col.updateSettings(patch);
      if ('theme' in patch) app.refreshTheme();
      toast(strings.decks.saved);
    } catch (e) {
      toastError(e);
    }
  };

  /** @param {() => void | Promise<void>} play */
  const sampleButton = (play) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-text',
        onclick: async () => {
          b.setAttribute('aria-busy', 'true');
          try {
            await play();
          } finally {
            b.removeAttribute('aria-busy');
          }
        },
      },
      `▶ ${t.ttsSample}`,
    );
    return b;
  };

  /** @typedef {import('../../core/lang/languages.js').StudyLanguage} StudyLanguage */

  // Azure voice of each speaker button per language (shared by all devices), with a sample
  /** @param {import('../../core/ai/tts.js').VoiceSlot} slot @param {StudyLanguage} lang */
  const voiceRow = (slot, lang) => {
    let voice = s.ttsVoices[lang][slot];
    const label = inLanguage(t.ttsVoices[slot], lang);
    const sample = sampleButton(async () => {
      try {
        await playLoaded(() => app.tts.sample(voice));
      } catch (e) {
        // the browser refused to play (no tap): nothing to tell
        if (e instanceof AiError || /** @type {any} */ (e)?.name !== 'NotAllowedError')
          toast(ttsError(e instanceof AiError ? e.code : 'failed'), { kind: 'error' });
      }
    });
    return row({
      label,
      stacked: true,
      control: h(
        'div',
        { class: 'voice-pick' },
        select(
          label,
          LANGUAGES[lang].voices.filter((v) => v.gender === slot).map((v) => [v.id, v.name]),
          voice,
          (v) => {
            voice = v;
            s.ttsVoices = { ...s.ttsVoices, [lang]: { ...s.ttsVoices[lang], [slot]: v } };
            saveSettings({ ttsVoices: s.ttsVoices });
          },
        ),
        sample,
      ),
    });
  };

  // the device's voice of each button per language, used offline (per device;
  // filled when the browser has listed the voices)
  /** @param {import('../../core/ai/tts.js').VoiceSlot} slot @param {StudyLanguage} lang */
  const deviceVoiceRow = (slot, lang) => {
    const label = inLanguage(t.deviceVoices[slot], lang);
    const picker = h('select', {
      class: 'input row-select',
      'aria-label': label,
      onchange: () => {
        writePref(deviceVoiceKey(slot, lang), picker.value);
        toast(strings.decks.saved);
      },
    });
    const sample = sampleButton(() => {
      unlockDeviceSpeech();
      speakOnDevice(voiceSample(lang), slot, picker.value).catch(() =>
        toast(strings.tts.noDeviceVoice, { kind: 'error' }),
      );
    });
    const box = h('div', { class: 'voice-pick' }, picker, sample);
    const r = row({ label, stacked: true, control: box });
    deviceVoices(lang).then((voices) => {
      if (!voices.length) {
        mount(box, h('p', { class: 'muted small' }, t.noDeviceVoices(t.studyLanguages[lang])));
        return;
      }
      const chosen = readPref(deviceVoiceKey(slot, lang), '');
      const auto = pickDeviceVoice(voices, slot, '');
      mount(
        picker,
        h('option', { value: '' }, `${t.deviceVoiceDefault}${auto ? ` · ${auto.name}` : ''}`),
        voices.map((v) =>
          h(
            'option',
            { value: v.voiceURI, selected: v.voiceURI === chosen },
            `${v.name}${v.localService ? '' : ' · online'}`,
          ),
        ),
      );
    });
    return r;
  };

  /** @type {import('../../core/ai/tts.js').VoiceSlot[]} */
  const slots = ['f', 'm'];
  const pronunciationRows = () => [
    ...(app.tts.available ? languages.flatMap((l) => slots.map((x) => voiceRow(x, l))) : []),
    ...(deviceSpeechAvailable()
      ? languages.flatMap((l) => slots.map((x) => deviceVoiceRow(x, l)))
      : []),
  ];

  /** @param {Partial<import('../../core/model/types.js').DeckConfig>} patch */
  const saveConfig = async (patch) => {
    try {
      await col.updateDeckConfig(DEFAULT_DECK_ID, patch);
      toast(strings.decks.saved);
    } catch (e) {
      toastError(e);
    }
  };

  /** @param {() => Promise<void>} fn */
  const act = async (fn) => {
    try {
      await fn();
      rerender();
    } catch (e) {
      toastError(e);
    }
  };

  // ----- freeze -----
  const awayInput = h('input', {
    class: 'input row-date',
    type: 'date',
    'aria-label': f.awaySince,
    value: toDateInput(info.awaySinceDefault),
    max: toDateInput(col.now()),
  });
  const awayError = h('p', { class: 'warning small', hidden: true });
  const awayForm = h(
    'form',
    {
      class: 'row-buttons',
      onsubmit: async (/** @type {Event} */ e) => {
        e.preventDefault();
        awayError.hidden = true;
        // the chosen day starts at the day cutoff, like the default
        const start = fromDateInput(awayInput.value, DEFAULT_ROLLOVER_HOUR);
        try {
          await col.freezeAwaySince(start);
          toast(f.applied);
          rerender();
        } catch (err) {
          if (err instanceof FreezeError) {
            awayError.textContent = f[/** @type {'reviewsInPeriod'} */ (err.code)] ?? err.message;
            awayError.hidden = false;
          } else toastError(err);
        }
      },
    },
    awayInput,
    h('button', { class: 'btn btn-small' }, strings.common.apply),
  );
  const frozen = info.frozen && info.active;
  const freezeGroup = listGroup(
    f.sectionTitle,
    [
      frozen
        ? row({
            label: f.frozenSince(formatDateTime(/** @type {any} */ (info.active).start)),
            hint: info.longFreeze && f.longWarning,
            control: h(
              'button',
              { class: 'btn btn-small primary', onclick: () => act(() => col.unfreezeNow()) },
              f.unfreeze,
            ),
          })
        : row({
            label: f.freezeNow,
            control: h(
              'button',
              { class: 'btn btn-small', onclick: () => act(() => col.freezeNow()) },
              f.freezeNow,
            ),
          }),
      !frozen && [row({ label: f.awaySince, hint: f.awaySinceHint, control: awayForm }), awayError],
      row({
        label: f.catchUpDays,
        id: 'set-catchup',
        control: numberInput({
          id: 'set-catchup',
          label: f.catchUpDays,
          value: s.catchUpDays,
          min: 0,
          max: 60,
          step: 1,
          onSave: (v) => saveSettings({ catchUpDays: v }),
        }),
      }),
    ],
    { footer: f.sectionBody },
  );

  /**
   * @param {string} id
   * @param {string} label
   * @param {number} value
   * @param {{min: number, max: number, step: number}} range
   * @param {(v: number) => void} onSave
   * @param {string} [hint]
   */
  const numberRow = (id, label, value, range, onSave, hint) =>
    row({ label, hint, id, control: numberInput({ id, label, value, ...range, onSave }) });

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    listGroup(strings.auth.account, [
      app.account
        ? row({
            label: strings.auth.signedInAs(app.account.email),
            control: h(
              'button',
              { class: 'btn btn-small', onclick: () => app.account?.signOut() },
              strings.auth.signOut,
            ),
          })
        : row({ label: strings.auth.localOnly }),
    ]),
    listGroup(
      t.scheduling,
      [
        numberRow(
          'set-retention',
          strings.decks.desiredRetention,
          cfg.desiredRetention,
          { min: 0.7, max: 0.99, step: 0.01 },
          (v) => saveConfig({ desiredRetention: v }),
        ),
        numberRow(
          'set-new',
          strings.decks.newPerDay,
          cfg.newPerDay,
          { min: 0, max: 9999, step: 1 },
          (v) => saveConfig({ newPerDay: v }),
          // a number per weekday in the preset wins over this one
          cfg.newPerWeekday?.length === 7 ? strings.decks.newPerWeekdayActive : undefined,
        ),
        numberRow(
          'set-reviews',
          strings.decks.reviewsPerDay,
          cfg.reviewsPerDay,
          { min: 0, max: 99999, step: 1 },
          (v) => saveConfig({ reviewsPerDay: v }),
        ),
        row({
          label: t.timeZone,
          hint: t.timeZoneHint,
          stacked: true,
          control: select(t.timeZone, timeZones(zone), zone, (v) => saveSettings({ timeZone: v })),
        }),
        switchRow({
          label: t.loadBalancer,
          hint: t.loadBalancerHint,
          checked: s.loadBalancer,
          onChange: (v) => saveSettings({ loadBalancer: v }),
        }),
        linkRow({
          label: strings.presets.manage,
          hint: strings.presets.manageHint,
          href: '/presets',
        }),
      ],
      { footer: t.schedulingHint },
    ),
    freezeGroup,
    listGroup(t.appearance, [
      row({
        label: t.theme,
        control: segmented({
          label: t.theme,
          options: Object.entries(t.themes),
          value: s.theme,
          onChange: (v) => saveSettings({ theme: /** @type {any} */ (v) }),
        }),
      }),
      // per device: the slider shows the level live, a sample of the answer buttons below it
      row({
        label: t.glass,
        hint: t.glassHint,
        stacked: true,
        control: glassControl(),
      }),
      // per device; every module reads its text when it loads, so the app reloads
      row({
        label: t.language,
        hint: t.languageHint,
        control: select(
          t.language,
          UI_LANGUAGES.map((l) => [l.value, l.label]),
          uiLanguage,
          (v) => {
            saveUiLanguage(/** @type {any} */ (v));
            location.reload();
          },
        ),
      }),
    ]),
    listGroup(
      t.studyLanguage,
      [
        row({
          label: t.studyLanguage,
          control: select(
            t.studyLanguage,
            STUDY_LANGUAGES.map((l) => [l, t.studyLanguages[l]]),
            s.studyLanguage,
            async (v) => {
              await saveSettings({ studyLanguage: /** @type {StudyLanguage} */ (v) });
              rerender(); // voices follow the languages in use
            },
          ),
        }),
        // a studied language without a deck yet: set one up in one step
        !decks.some((d) => d.language === s.studyLanguage || (d.aiRole && !d.language)) &&
          linkRow({
            label: t.setUpLanguage(capitalize(t.studyLanguages[s.studyLanguage])),
            hint: t.setUpLanguageHint,
            onClick: async () => {
              const name = capitalize(t.studyLanguages[s.studyLanguage]);
              try {
                await setUpLanguage(col, /** @type {any} */ (s.studyLanguage), name);
                toast(t.setUpDone(name), {
                  actionLabel: strings.common.undo,
                  onAction: async () => {
                    await col.undo.undo();
                    rerender();
                  },
                });
                rerender();
              } catch (e) {
                toastError(e);
              }
            },
          }),
      ],
      { footer: t.studyLanguageHint },
    ),
    reminderSettings(app.reminders),
    hasKeyboard() && shortcutSettings(),
    listGroup(
      strings.guide.title,
      [
        linkRow({
          label: strings.guide.again,
          onClick: () => {
            resetGuides();
            app.navigate('/');
          },
        }),
      ],
      { footer: strings.guide.againHint },
    ),
    listGroup(
      t.audio,
      [
        switchRow({
          label: t.autoplay,
          checked: s.audioAutoplay,
          onChange: (v) => saveSettings({ audioAutoplay: v }),
        }),
        ...pronunciationRows(),
        // per device: the microphone and its speech models (ui/components/pron-button.js)
        switchRow({
          label: strings.pron.setting,
          hint: strings.pron.settingHint,
          checked: pronEnabled(),
          onChange: (v) => writePref('pron.enabled', v),
        }),
        linkRow({
          label: strings.pron.remove,
          onClick: async () => {
            await app.pron.removeModels();
            toast(strings.pron.removed);
          },
        }),
      ],
      { footer: t.ttsVoiceHint },
    ),
    listGroup(
      t.ai,
      [
        row({
          label: t.aiLanguage,
          control: segmented({
            label: t.aiLanguage,
            options: ['PL', 'EN', 'JA'].map((v) => [v, v]),
            value: s.aiLanguage,
            onChange: (v) => saveSettings({ aiLanguage: /** @type {any} */ (v) }),
          }),
        }),
        row({
          label: t.aiModel,
          stacked: true,
          control: select(
            t.aiModel,
            AI_MODEL_CHOICES.map((v) => [v, t.aiModels[v]]),
            s.aiModel,
            (v) => saveSettings({ aiModel: /** @type {any} */ (v) }),
          ),
        }),
        offersKatakana(s.studyLanguage) &&
          switchRow({
            label: t.aiKatakana,
            hint: t.aiKatakanaHint,
            checked: s.aiKatakana,
            onChange: (v) => saveSettings({ aiKatakana: v }),
          }),
      ],
      { footer: t.aiModelHint },
    ),
    listGroup(t.sync, [
      numberRow(
        'set-budget',
        t.writeBudget,
        s.importWriteBudget,
        { min: 500, max: 20000, step: 500 },
        (v) => saveSettings({ importWriteBudget: v }),
      ),
    ]),
    listGroup(strings.exporter.title, [
      linkRow({ label: strings.exporter.start, hint: strings.exporter.format, href: '/export' }),
    ]),
    import.meta.env.DEV &&
      listGroup(t.dev, [
        linkRow({
          label: t.resetLocal,
          danger: true,
          onClick: async () => {
            if (
              !(await confirmDialog(t.resetConfirm, { confirmLabel: t.resetLocal, danger: true }))
            )
              return;
            await col.resetLocalData();
            await app.media.clear();
            await app.checkpoints.clear();
            location.assign('/');
          },
        }),
      ]),
  );
}

/** Liquid Glass slider (app/glass.js) with the four answer buttons as a sample. */
function glassControl() {
  const value = h('output', { class: 'muted small' }, String(glassLevel()));
  const range = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'range',
      class: 'glass-range',
      min: 0,
      max: 100,
      step: 5,
      value: String(glassLevel()),
      'aria-label': strings.settings.glass,
      oninput: (/** @type {Event} */ e) => {
        const v = Number(/** @type {HTMLInputElement} */ (e.target).value);
        value.textContent = String(v);
        applyGlass(v);
      },
      onchange: (/** @type {Event} */ e) =>
        saveGlass(Number(/** @type {HTMLInputElement} */ (e.target).value)),
    })
  );
  const st = strings.study;
  return h(
    'div',
    { class: 'glass-setting' },
    h('div', { class: 'actions-row' }, range, value),
    h(
      'div',
      { class: 'glass-sample', 'aria-hidden': 'true' },
      h(
        'div',
        { class: 'rating-buttons' },
        [st.again, st.hard, st.good, st.easy].map((label, i) =>
          h(
            'span',
            { class: `btn rate rate-${i + 1}` },
            h('span', { class: 'rate-ivl' }, ['1m', '6m', '1d', '4d'][i]),
            h('span', null, label),
          ),
        ),
      ),
    ),
  );
}
