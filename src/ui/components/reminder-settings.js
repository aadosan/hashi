/**
 * Notifications section of Settings (SPEC §12.1): when to remind (shared by all devices) and this device
 * (permission and subscription).
 */
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';
import { countsOn, countsTotal, localParts } from '../../core/reminders/reminders.js';
import { listGroup, row, segmented, switchRow } from './form-rows.js';

const t = strings.reminders;

/**
 * Rule in words.
 * @param {import('../../core/reminders/reminders.js').ReminderSettings} s
 */
export function describeReminders(s) {
  if (!s.enabled) return t.disabled;
  if (!s.days.length) return t.noDays;
  if (!s.hours.length) return t.noHours;
  const days = s.days.map((d) => t.dayNames[d]).join(t.daySeparator);
  const times = s.hours.map(hourLabel).join(t.daySeparator);
  const rule = t.describe(days, times, t.conditions[s.condition]);
  return s.tone === 'ambitious' ? `${rule} ${t.describeRescue(hourLabel(s.rescueHour))}` : rule;
}

/** Add or remove a value, keeping the list ascending. @param {number[]} list @param {number} x */
const toggle = (list, x) =>
  (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]).sort((a, b) => a - b);

/** @param {number} h */
const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

/**
 * @param {import('../../services/reminders.js').ReminderService} reminders
 * @param {{now?: () => number}} [o]
 * @returns {HTMLElement}
 */
export function reminderSettings(reminders, o = {}) {
  const now = o.now ?? (() => Date.now());
  const root = h('div', { class: 'reminders' });
  const saveStatus = h('span', { class: 'reminder-status', role: 'status' });
  const deviceStatus = h('span', { class: 'reminder-status', role: 'status' });

  if (!reminders.available) {
    mount(root, listGroup(t.title, [row({ label: t.needLogin })]));
    return root;
  }

  /** @param {Partial<import('../../core/reminders/reminders.js').ReminderSettings>} patch */
  const save = async (patch) => {
    saveStatus.textContent = t.saving;
    const r = await reminders.saveSettings(patch);
    saveStatus.textContent = r === 'ok' ? t.saved : r === 'pending' ? t.savePending : t.saveFailed;
  };

  function whenSection() {
    const s = reminders.settings();
    const enabled = switchRow({
      label: t.remind,
      checked: s.enabled,
      onChange: (v) => save({ enabled: v }),
    });
    const days = h(
      'div',
      { class: 'day-toggles', role: 'group', 'aria-label': t.sectionWhen },
      [1, 2, 3, 4, 5, 6, 7].map((d) =>
        h(
          'button',
          {
            type: 'button',
            class: 'day-toggle',
            'aria-pressed': String(s.days.includes(d)),
            'aria-label': t.dayNames[d],
            onclick: () => {
              const cur = reminders.settings().days;
              save({ days: toggle(cur, d) });
            },
          },
          t.days[d],
        ),
      ),
    );
    // several reminders a day: one toggle per hour, like the weekdays
    const hours = h(
      'div',
      { class: 'hour-toggles', role: 'group', 'aria-label': t.hours },
      Array.from({ length: 24 }, (_, i) =>
        h(
          'button',
          {
            type: 'button',
            class: 'day-toggle',
            'aria-pressed': String(s.hours.includes(i)),
            'aria-label': hourLabel(i),
            onclick: () => {
              const cur = reminders.settings().hours;
              save({ hours: toggle(cur, i) });
            },
          },
          String(i).padStart(2, '0'),
        ),
      ),
    );
    const condition = h(
      'select',
      {
        class: 'input',
        onchange: (/** @type {Event} */ e) =>
          save({
            condition: /** @type {any} */ (/** @type {HTMLSelectElement} */ (e.target).value),
          }),
      },
      /** @type {const} */ (['due', 'always']).map((c) =>
        h('option', { value: c, selected: s.condition === c }, t.conditions[c]),
      ),
    );

    const tone = segmented({
      label: t.tone,
      options: [
        ['calm', t.tones.calm],
        ['ambitious', t.tones.ambitious],
      ],
      value: s.tone,
      onChange: (v) => save({ tone: /** @type {any} */ (v) }),
    });
    // one time field: the function runs hourly, so minutes are dropped; from 04:00
    // because earlier hours belong to the previous study day
    const rescue = h('input', {
      type: 'time',
      class: 'input',
      step: 3600,
      value: hourLabel(s.rescueHour),
      'aria-label': t.rescueHour,
      onchange: (/** @type {Event} */ e) => {
        const hour = Number(/** @type {HTMLInputElement} */ (e.target).value.split(':')[0]);
        if (Number.isInteger(hour)) save({ rescueHour: Math.min(23, Math.max(4, hour)) });
      },
    });

    // what today's next reminder would say, from the stored forecast
    const today = localParts(now(), s.timeZone);
    const next = s.hours.find((x) => x >= today.hour) ?? s.hours.at(-1);
    const counts = countsOn(reminders.forecast(), today.dateKey, next);
    const preview =
      counts && countsTotal(counts) === 0 && s.condition === 'due'
        ? t.nothingToday
        : t.preview + (counts && countsTotal(counts) > 0 ? t.notifyBody(counts) : t.notifyGeneric);

    return listGroup(
      t.title,
      [
        enabled,
        row({ label: t.sectionWhen, control: days, stacked: true }),
        row({ label: t.hours, control: hours, stacked: true }),
        row({ label: t.when, control: condition }),
        row({ label: t.tone, hint: t.toneHint, control: tone }),
        s.tone === 'ambitious' && row({ label: t.rescueHour, hint: t.rescueHint, control: rescue }),
      ],
      {
        footer: h(
          'span',
          null,
          describeReminders(s),
          s.enabled ? h('span', { class: 'reminder-preview' }, preview) : null,
          saveStatus,
        ),
      },
    );
  }

  const devicePart = h('div');

  async function renderDevice() {
    const state = await reminders.deviceState();
    const buttons = [];
    if (state === 'default' || state === 'granted-off')
      buttons.push(
        h(
          'button',
          {
            type: 'button',
            class: 'btn primary',
            onclick: async () => {
              const r = await reminders.enable();
              deviceStatus.textContent = r === 'failed' ? t.registerFailed : '';
              renderDevice();
            },
          },
          t.enable,
        ),
      );
    if (state === 'on')
      buttons.push(
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              await reminders.disable();
              renderDevice();
            },
          },
          t.disable,
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              deviceStatus.textContent = t.testSending;
              const r = await reminders.sendTest();
              deviceStatus.textContent = !r
                ? t.testFailed
                : r.sent
                  ? t.testSent(r.sent)
                  : t.testNoDevices;
            },
          },
          t.test,
        ),
      );
    mount(
      devicePart,
      listGroup(
        t.sectionDevice,
        [
          row({
            label: t.states[state],
            control: buttons.length ? h('div', { class: 'row-buttons' }, buttons) : null,
            stacked: buttons.length > 1,
          }),
        ],
        { footer: deviceStatus },
      ),
    );
  }

  const whenPart = h('div');
  const render = () => {
    mount(whenPart, whenSection());
    renderDevice();
  };
  mount(root, whenPart, devicePart);
  render();

  let shown = false;
  const off = reminders.onChange(() => {
    if (root.isConnected) shown = true;
    else if (shown) return off(); // left the Settings screen
    render();
  });
  return root;
}
