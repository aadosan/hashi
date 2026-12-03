import { describe, it, expect } from 'vitest';
import { withDefaults } from '../../src/services/settings.js';
import { DAY_MS } from '../../src/core/sched/day.js';

describe('withDefaults freeze periods', () => {
  const start = Date.UTC(2026, 10, 26, 19, 0); // 04:00 JST
  const partial = 3 * DAY_MS + (10 * 60 + 51) * 60_000;

  it('rounds an ended freeze saved before 1.0.0 down to whole days', () => {
    const s = withDefaults({ freezePeriods: [{ start, end: start + partial }] });
    expect(s.freezePeriods).toEqual([{ start, end: start + 3 * DAY_MS }]);
  });

  it('keeps whole-day and active freezes as they are', () => {
    const periods = [
      { start, end: start + 2 * DAY_MS },
      { start: start + 5 * DAY_MS, end: null },
    ];
    expect(withDefaults({ freezePeriods: periods }).freezePeriods).toEqual(periods);
  });
});
