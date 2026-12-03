// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { reminderSettings, describeReminders } from '../../src/ui/components/reminder-settings.js';
import { normalizeSettings } from '../../src/core/reminders/reminders.js';
import { strings } from '../../src/strings/index.js';

const t = strings.reminders;
const flush = () => new Promise((r) => setTimeout(r, 0));
const NOW = Date.UTC(2026, 9, 13, 10); // Tuesday

/** @param {object} initial @param {object | null} [forecast] */
function fakeService(initial, forecast = null) {
  let s = normalizeSettings({ timeZone: 'Europe/Warsaw', ...initial });
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {object[]} */
  const saved = [];
  return {
    saved,
    service: /** @type {any} */ ({
      available: true,
      settings: () => s,
      forecast: () => forecast,
      onChange: (/** @type {() => void} */ cb) => (listeners.add(cb), () => listeners.delete(cb)),
      saveSettings: async (/** @type {object} */ patch) => {
        saved.push(patch);
        s = normalizeSettings({ ...s, ...patch });
        for (const l of listeners) l();
        return 'ok';
      },
      deviceState: async () => 'default',
    }),
  };
}

describe('reminder settings', () => {
  it('toggles weekdays and describes the rule', async () => {
    const { service, saved } = fakeService({ enabled: true, days: [1], hours: [7] });
    const el = reminderSettings(service, { now: () => NOW });
    document.body.replaceChildren(el);
    const day = (/** @type {number} */ d) =>
      /** @type {HTMLButtonElement} */ (el.querySelector(`[aria-label="${t.dayNames[d]}"]`));
    expect(day(1).getAttribute('aria-pressed')).toBe('true');
    day(3).click();
    await flush();
    expect(saved).toEqual([{ days: [1, 3] }]);
    expect(day(3).getAttribute('aria-pressed')).toBe('true');
    expect(el.textContent).toContain(describeReminders(service.settings()));
    expect(el.textContent).toContain(t.preview + t.notifyGeneric);
    expect(el.textContent).toContain(t.enable);
  });

  it('picks several hours a day', async () => {
    const { service, saved } = fakeService({ enabled: true, days: [2], hours: [7] });
    const el = reminderSettings(service, { now: () => NOW });
    document.body.replaceChildren(el);
    const hour = (/** @type {string} */ label) =>
      /** @type {HTMLButtonElement} */ (el.querySelector(`.hour-toggles [aria-label="${label}"]`));
    hour('20:00').click();
    await flush();
    hour('14:00').click();
    await flush();
    expect(saved).toEqual([{ hours: [7, 20] }, { hours: [7, 14, 20] }]);
    expect(describeReminders(service.settings())).toContain('07:00, 14:00, 20:00');
    hour('07:00').click();
    await flush();
    expect(saved.at(-1)).toEqual({ hours: [14, 20] });
  });

  it('previews today from the forecast', () => {
    const { service } = fakeService(
      { enabled: true },
      { computedAt: 0, days: { '2026-10-13': { new: 0, learn: 0, review: 0 } } },
    );
    const el = reminderSettings(service, { now: () => NOW });
    expect(el.textContent).toContain(t.nothingToday);
  });

  it('asks to sign in without an account', () => {
    const el = reminderSettings(/** @type {any} */ ({ available: false }));
    expect(el.textContent).toContain(t.needLogin);
  });

  it('says when reminders are off or have no day', () => {
    expect(describeReminders(normalizeSettings({}))).toBe(t.disabled);
    expect(describeReminders(normalizeSettings({ enabled: true, days: [] }))).toBe(t.noDays);
    expect(describeReminders(normalizeSettings({ enabled: true, hours: [] }))).toBe(t.noHours);
  });

  it('shows the rescue hour only in the ambitious tone and saves full hours', async () => {
    const { service, saved } = fakeService({ enabled: true, days: [2], hours: [7] });
    const el = reminderSettings(service, { now: () => NOW });
    document.body.replaceChildren(el);
    const time = () =>
      /** @type {HTMLInputElement | null} */ (el.querySelector('input[type="time"]'));
    expect(time()?.value).toBe('20:00');
    expect(describeReminders(service.settings())).toContain(t.describeRescue('20:00'));
    const input = /** @type {HTMLInputElement} */ (time());
    input.value = '21:30';
    input.dispatchEvent(new Event('change'));
    await flush();
    expect(saved.at(-1)).toEqual({ rescueHour: 21 });
    expect(time()?.value).toBe('21:00');

    const calm = /** @type {HTMLInputElement} */ (
      el.querySelector('input[type="radio"][value="calm"]')
    );
    calm.checked = true;
    calm.dispatchEvent(new Event('change'));
    await flush();
    expect(saved.at(-1)).toEqual({ tone: 'calm' });
    expect(time()).toBeNull();
    expect(describeReminders(service.settings())).not.toContain(t.describeRescue('21:00'));
  });

  it('keeps an early rescue hour from 04:00', async () => {
    const { service, saved } = fakeService({ enabled: true, days: [2], hours: [7] });
    const el = reminderSettings(service, { now: () => NOW });
    document.body.replaceChildren(el);
    const input = /** @type {HTMLInputElement} */ (el.querySelector('input[type="time"]'));
    input.value = '02:00';
    input.dispatchEvent(new Event('change'));
    await flush();
    expect(saved.at(-1)).toEqual({ rescueHour: 4 });
  });
});
