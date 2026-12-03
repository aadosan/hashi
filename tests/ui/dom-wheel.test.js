// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { wheelScrollsX } from '../../src/ui/dom.js';

/** A row 300px wide showing 100px of it. */
function row(scrollLeft = 0) {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollWidth', { value: 300 });
  Object.defineProperty(el, 'clientWidth', { value: 100 });
  el.scrollLeft = scrollLeft;
  wheelScrollsX(el);
  return el;
}
const wheel = (/** @type {WheelEventInit} */ init) =>
  new WheelEvent('wheel', { cancelable: true, bubbles: true, ...init });

describe('wheelScrollsX', () => {
  it('turns a vertical wheel into horizontal scroll', () => {
    const el = row();
    const e = wheel({ deltaY: 50 });
    el.dispatchEvent(e);
    expect(el.scrollLeft).toBe(50);
    expect(e.defaultPrevented).toBe(true);
  });

  it('counts line deltas as 16px', () => {
    const el = row();
    el.dispatchEvent(wheel({ deltaY: 3, deltaMode: 1 }));
    expect(el.scrollLeft).toBe(48);
  });

  it('lets the page scroll at either end of the row', () => {
    const start = row(0);
    const up = wheel({ deltaY: -50 });
    start.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(false);
    const end = row(200);
    const down = wheel({ deltaY: 50 });
    end.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
  });

  it('leaves horizontal gestures and pinch zoom alone', () => {
    const el = row(10);
    const side = wheel({ deltaX: 40, deltaY: 5 });
    el.dispatchEvent(side);
    const zoom = wheel({ deltaY: 40, ctrlKey: true });
    el.dispatchEvent(zoom);
    expect(el.scrollLeft).toBe(10);
    expect(side.defaultPrevented || zoom.defaultPrevented).toBe(false);
  });
});
