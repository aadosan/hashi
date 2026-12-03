// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from '../../src/ui/components/toast.js';

const region = () => /** @type {HTMLElement} */ (document.querySelector('.toast-region'));

afterEach(() => vi.useRealTimers());

describe('toast', () => {
  it('closes on a tap outside it, and the tap still reaches its target', () => {
    const button = document.createElement('button');
    let clicked = 0;
    button.addEventListener('pointerdown', () => clicked++);
    document.body.append(button);
    toast('2 change(s)', { actionLabel: 'Refresh', onAction: () => {} });
    expect(region().textContent).toContain('2 change(s)');
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(region().childElementCount).toBe(0);
    expect(clicked).toBe(1);
  });

  it('a tap on the toast itself keeps it open', () => {
    toast('Saved', { actionLabel: 'Undo', onAction: () => {} });
    region()
      .querySelector('span')
      ?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(region().childElementCount).toBe(1);
  });

  it('honours a short timeout', () => {
    vi.useFakeTimers();
    toast('2 change(s)', { actionLabel: 'Refresh', onAction: () => {}, timeout: 2000 });
    vi.advanceTimersByTime(1999);
    expect(region().childElementCount).toBe(1);
    vi.advanceTimersByTime(1);
    expect(region().childElementCount).toBe(0);
  });
});
