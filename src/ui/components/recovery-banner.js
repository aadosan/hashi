/**
 * Backlog recovery banner on the Decks screen (core/sched/recovery.js): offers
 * to spread a pile of overdue reviews over a few days, or shows the plan that
 * runs today.
 */
import { h, readPref, writePref } from '../dom.js';
import { strings } from '../../strings/index.js';
import { toast, toastError } from './toast.js';
import { segmented } from './form-rows.js';
import { RECOVERY_DAYS } from '../../core/sched/recovery.js';

const t = strings.recovery;

/**
 * A comfortable length: about one and a half normal days of extra work a day,
 * so the backlog is gone within the plan without doubling the daily work. At
 * least 20 a day: with little history (average near 0) every plan would
 * otherwise be the longest.
 * Shortest length from RECOVERY_DAYS that keeps the overdue reviews per day at or
 * below that; the longest when none does.
 * @param {number} overdue
 * @param {number} average  usual reviews a day
 */
export function suggestedDays(overdue, average) {
  const perDay = Math.max(20, Math.round(average * 1.5));
  return RECOVERY_DAYS.find((d) => overdue / d <= perDay) ?? RECOVERY_DAYS.at(-1);
}

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {Awaited<ReturnType<import('../../services/collection.js').CollectionService['recoveryInfo']>>} info
 * @param {() => void} onChange
 */
export function recoveryBanner(app, info, onChange) {
  if (info.active) {
    const a = info.active;
    return h(
      'div',
      { class: 'banner banner-info recovery', role: 'status' },
      h(
        'div',
        null,
        h('strong', null, t.activeTitle(a.day, a.days)),
        h('p', null, t.activeBody(a.left)),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-small',
          onclick: async () => {
            try {
              await app.col.endRecovery();
              onChange();
              toast(t.ended);
            } catch (e) {
              toastError(e);
            }
          },
        },
        t.end,
      ),
    );
  }
  const offer = info.offer;
  if (!offer) return null;
  // "Not now" hides the offer until the next study day (04:00, collection zone)
  const today = String(info.day);
  if (readPref('recoveryDismissed', '') === today) return null;
  let days = suggestedDays(offer.overdue, offer.average);
  const banner = h(
    'div',
    {
      class: 'banner banner-info recovery',
      role: 'region',
      'aria-label': t.offerTitle(offer.overdue),
    },
    h(
      'div',
      null,
      h('strong', null, t.offerTitle(offer.overdue)),
      h('p', null, t.offerBody(Math.round(offer.average))),
    ),
    h(
      'div',
      { class: 'recovery-choice' },
      segmented({
        label: t.daysLabel,
        options: RECOVERY_DAYS.map((d) => [String(d), t.days(d)]),
        value: String(days),
        onChange: (v) => {
          days = Number(v);
        },
      }),
      h(
        'div',
        { class: 'row-buttons' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small primary',
            onclick: async () => {
              try {
                await app.col.startRecovery(days);
                onChange();
                toast(t.started(days));
              } catch (e) {
                toastError(e);
              }
            },
          },
          t.start,
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small btn-text',
            onclick: () => {
              writePref('recoveryDismissed', today);
              banner.remove();
            },
          },
          t.notNow,
        ),
      ),
    ),
  );
  return banner;
}
