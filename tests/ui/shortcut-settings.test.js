// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { shortcutSettings } from '../../src/ui/components/shortcut-settings.js';
import { SHORTCUTS } from '../../src/ui/shortcuts.js';

describe('shortcut settings', () => {
  it('renders a labelled row per action', () => {
    const el = shortcutSettings();
    const buttons = [...el.querySelectorAll('.kbd-btn')];
    expect(buttons).toHaveLength(Object.keys(SHORTCUTS).length);
    for (const b of buttons) expect(b.getAttribute('aria-label')).toBeTruthy();
  });
});
