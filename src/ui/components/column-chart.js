/**
 * Single-series column chart in plain HTML (stats screen). One hue (accent),
 * columns at most 24px wide with a rounded data end and a 2px surface gap,
 * hairline gridlines with clean ticks, the maximum labeled at its cap, a tooltip
 * on hover and keyboard focus, and a table view. Columns marked `gap` (frozen
 * days) are drawn as a hatched placeholder instead of a value.
 */
import { h } from '../dom.js';
import { locale, strings } from '../../strings/index.js';

/**
 * @typedef {object} Column
 * @property {string} label       short axis label ("12", "Mon")
 * @property {string} title       full label for tooltip and table ("Tue, 12 May")
 * @property {number} value
 * @property {boolean} [gap]      no value: shown as a marked gap
 */

/** Clean tick step for a maximum: 1, 2, 5 x 10^n, about 4 ticks. @param {number} max */
export function niceStep(max) {
  if (max <= 4) return 1;
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = [1, 2, 5, 10].find((u) => u * pow >= raw) ?? 10;
  return unit * pow;
}

/**
 * @param {{columns: Column[], unit: (n: number) => string, gapLabel?: string, label: string}} o
 *   unit: value text for tooltip and table ("12 reviews")
 */
export function columnChart(o) {
  const t = strings.stats;
  const max = Math.max(0, ...o.columns.map((c) => (c.gap ? 0 : c.value)));
  const step = niceStep(max);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const maxIndex = max > 0 ? o.columns.findIndex((c) => !c.gap && c.value === max) : -1;

  const tooltip = h('div', { class: 'chart-tooltip', role: 'status', hidden: true });
  const plot = h('div', { class: 'chart-plot' });
  for (const v of ticks) {
    plot.append(
      h(
        'div',
        { class: 'chart-grid', style: { bottom: `${(v / top) * 100}%` } },
        h('span', { class: 'chart-tick' }, v.toLocaleString(locale)),
      ),
    );
  }
  const cols = h('div', { class: 'chart-cols' });
  o.columns.forEach((c, i) => {
    const valueText = c.gap ? (o.gapLabel ?? '') : o.unit(c.value);
    const show = () => {
      tooltip.replaceChildren(h('strong', null, valueText), h('span', { class: 'muted' }, c.title));
      tooltip.hidden = false;
      const left = (i + 0.5) / o.columns.length;
      tooltip.style.left = `${left * 100}%`;
      tooltip.classList.toggle('flip', left > 0.7);
    };
    const hide = () => (tooltip.hidden = true);
    const bar = c.gap
      ? h('div', { class: 'chart-bar gap' })
      : h('div', { class: 'chart-bar', style: { height: `${(c.value / top) * 100}%` } });
    cols.append(
      h(
        'div',
        {
          class: 'chart-col',
          tabindex: 0,
          'aria-label': `${c.title}: ${valueText}`,
          onpointerenter: show,
          onpointerleave: hide,
          onfocus: show,
          onblur: hide,
        },
        i === maxIndex &&
          h(
            'span',
            { class: 'chart-cap', style: { bottom: `${(c.value / top) * 100}%` } },
            c.value.toLocaleString(locale),
          ),
        bar,
      ),
    );
  });
  plot.append(cols, tooltip);

  const axis = h(
    'div',
    { class: 'chart-axis' },
    o.columns.map((c, i) =>
      h(
        'span',
        null,
        // every label on short charts, then about every fifth so they never collide
        o.columns.length <= 14 || i % 5 === (o.columns.length - 1) % 5 ? c.label : '',
      ),
    ),
  );

  const table = h(
    'details',
    { class: 'chart-table' },
    h('summary', null, t.asTable),
    h(
      'table',
      { class: 'summary-table' },
      h(
        'tbody',
        null,
        o.columns.map((c) =>
          h(
            'tr',
            null,
            h('td', null, c.title),
            h('td', null, c.gap ? (o.gapLabel ?? '') : c.value.toLocaleString(locale)),
          ),
        ),
      ),
    ),
  );

  return h(
    'figure',
    { class: 'chart', 'aria-label': o.label },
    plot,
    axis,
    o.gapLabel && o.columns.some((c) => c.gap)
      ? h(
          'p',
          { class: 'chart-key muted small' },
          h('span', { class: 'chart-key-gap' }),
          o.gapLabel,
        )
      : null,
    table,
  );
}
