// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createShell } from '../../src/app/shell.js';
import { strings } from '../../src/strings/index.js';

describe('shell streak', () => {
  const pill = (root) => /** @type {HTMLAnchorElement} */ (root.querySelector('.streak-pill'));

  it('shows the streak next to the sync status, linking to Stats', () => {
    const root = document.createElement('div');
    const shell = createShell(root);
    shell.setStreak({ current: 56, best: 56, clearedToday: false, frozen: false });
    const el = pill(root);
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain('56');
    expect(el.textContent).toContain('🔥');
    expect(el.getAttribute('href')).toBe('/stats');
    expect(el.getAttribute('aria-label')).toBe(strings.streak.chipTitle(56));
    expect(el.nextElementSibling?.classList.contains('sync-indicator')).toBe(true);
  });

  it('shows a frozen streak with snow and hides an empty one', () => {
    const root = document.createElement('div');
    const shell = createShell(root);
    shell.setStreak({ current: 3, best: 5, clearedToday: false, frozen: true });
    expect(pill(root).textContent).toContain('❄️');
    shell.setStreak({ current: 0, best: 5, clearedToday: false, frozen: false });
    expect(pill(root).hidden).toBe(true);
    shell.setStreak(null);
    expect(pill(root).hidden).toBe(true);
  });
});
