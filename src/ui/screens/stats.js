/**
 * Statistics screen (SPEC §12): headline numbers, reviews per day for the last
 * 30 days (frozen days shown as a gap), true retention, cards by state and the
 * 14-day forecast, for all decks or one deck with its subdecks.
 */
import { h, mount } from '../dom.js';
import { locale, strings } from '../../strings/index.js';
import { computeStats } from '../../core/stats/stats.js';
import { buildDeckTree, subtreeIds } from '../../core/model/decks.js';
import { isFrozen } from '../../core/sched/clock.js';
import { columnChart } from '../components/column-chart.js';
import { toastError } from '../components/toast.js';

const t = strings.stats;

/** @param {import('../../app/context.js').AppContext} app */
export function statsScreen(app) {
  const section = h(
    'section',
    { class: 'screen stats' },
    h('p', { class: 'muted' }, strings.common.loading),
  );
  build(app, section).catch(toastError);
  return section;
}

/** @param {number} ms */
const dayTitle = (ms) =>
  new Date(ms).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });

/**
 * @param {string} label
 * @param {string} value
 * @param {string} [hint]
 */
const tile = (label, value, hint) =>
  h(
    'div',
    { class: 'stat-tile' },
    h('span', { class: 'stat-label' }, label),
    h('span', { class: 'stat-value' }, value),
    hint && h('span', { class: 'stat-hint muted small' }, hint),
  );

/**
 * @param {import('../../app/context.js').AppContext} app
 * @param {HTMLElement} section
 */
async function build(app, section) {
  const { col } = app;
  const [snap, settings, streak] = await Promise.all([
    col.snapshot(),
    col.getSettings(),
    app.streak.info(),
  ]);
  const tree = buildDeckTree(snap.decks);
  const decks = [...snap.decks].sort((a, b) => a.name.localeCompare(b.name));
  const deckSelect = h(
    'select',
    { class: 'input', 'aria-label': t.deck },
    h('option', { value: '' }, t.allDecks),
    decks.map((d) => h('option', { value: String(d.id) }, d.name)),
  );
  const body = h('div', { class: 'stats-body' });

  const render = () => {
    const deckId = deckSelect.value ? Number(deckSelect.value) : null;
    const scope = deckId === null ? null : new Set(subtreeIds(tree, deckId));
    const cards = scope ? snap.cards.filter((c) => scope.has(c.deckId)) : snap.cards;
    const now = col.now();
    const s = computeStats({ cards, periods: settings.freezePeriods, nowReal: now });
    const pct = s.retention.rate === null ? '–' : `${(s.retention.rate * 100).toFixed(1)}%`;

    mount(
      body,
      h(
        'div',
        { class: 'stat-row' },
        tile(t.reviewsToday, s.reviewsToday.toLocaleString(locale)),
        tile(t.reviews30, s.reviewsTotal.toLocaleString(locale)),
        tile(
          t.retention,
          pct,
          s.retention.total
            ? t.retentionHint(s.retention.passed, s.retention.total)
            : t.noRetention,
        ),
      ),
      h('h2', { class: 'small-heading' }, t.daily),
      columnChart({
        label: t.daily,
        unit: t.reviews,
        gapLabel: t.frozen,
        columns: s.daily.map((b) => ({
          label: String(new Date(b.start).getDate()),
          title: dayTitle(b.start),
          value: b.count,
          gap: b.frozen && b.count === 0,
        })),
      }),
      h('h2', { class: 'small-heading' }, t.forecast),
      isFrozen(now, settings.freezePeriods)
        ? h('p', { class: 'banner banner-info' }, t.frozenNow)
        : h('p', { class: 'muted small' }, t.forecastHint),
      columnChart({
        label: t.forecast,
        unit: t.due,
        columns: s.forecast.map((f) => {
          const day = new Date(now);
          day.setDate(day.getDate() + f.offset);
          return {
            label: f.offset === 0 ? t.today : String(day.getDate()),
            title: f.offset === 0 ? t.today : dayTitle(day.getTime()),
            value: f.count,
          };
        }),
      }),
      h('h2', { class: 'small-heading' }, t.states),
      h(
        'div',
        { class: 'stat-row' },
        tile(t.new, s.states.new.toLocaleString(locale)),
        tile(t.learning, s.states.learning.toLocaleString(locale)),
        tile(t.review, s.states.review.toLocaleString(locale)),
        tile(t.suspended, s.states.suspended.toLocaleString(locale)),
      ),
    );
  };
  deckSelect.addEventListener('change', render);

  mount(
    section,
    h('div', { class: 'screen-header' }, h('h1', null, t.title)),
    // the streak is for the whole collection: above the deck filter
    h(
      'div',
      { class: 'stat-row' },
      tile(
        strings.streak.label,
        `${streak.frozen ? '❄️' : '🔥'} ${strings.streak.days(streak.current)}`,
        strings.streak.best(streak.best),
      ),
    ),
    h('div', { class: 'stats-filters' }, h('label', { class: 'field-label' }, t.deck, deckSelect)),
    body,
  );
  render();
}
