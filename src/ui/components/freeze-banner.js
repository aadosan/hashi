/**
 * Banner for frozen time / catch-up mode (SPEC §3.1). Shown on the Decks screen.
 */
import { h } from '../dom.js';
import { strings } from '../../strings/index.js';
import { formatDateTime } from '../format.js';
import { toastError } from './toast.js';
import { DAY_MS } from '../../core/sched/day.js';

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {Awaited<ReturnType<import('../../services/collection.js').CollectionService['freezeInfo']>>} info
 * @param {() => void} onChange
 */
export function freezeBanner(app, info, onChange) {
  if (info.frozen && info.active) {
    return h(
      'div',
      { class: 'banner banner-frozen', role: 'status' },
      h(
        'div',
        null,
        h('strong', null, strings.freeze.frozenTitle),
        h('p', null, strings.freeze.frozenSince(formatDateTime(info.active.start))),
      ),
      info.longFreeze && h('p', { class: 'banner-warning' }, strings.freeze.longWarning),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: async () => {
            try {
              await app.col.unfreezeNow();
              onChange();
            } catch (e) {
              toastError(e);
            }
          },
        },
        strings.freeze.unfreeze,
      ),
    );
  }
  if (info.catchUp && info.catchUpEndsAt !== null) {
    const daysLeft = Math.max(1, Math.ceil((info.catchUpEndsAt - app.col.now()) / DAY_MS));
    return h(
      'div',
      { class: 'banner banner-info', role: 'status' },
      strings.freeze.catchUp(daysLeft),
    );
  }
  return null;
}
