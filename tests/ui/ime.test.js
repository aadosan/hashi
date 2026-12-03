import { describe, expect, it } from 'vitest';
import { isImeKey } from '../../src/ui/dom.js';

const key = (/** @type {Partial<KeyboardEvent>} */ o) =>
  /** @type {KeyboardEvent} */ ({ key: 'Enter', isComposing: false, keyCode: 13, ...o });

describe('isImeKey', () => {
  it('a plain Enter is not an IME key', () => {
    expect(isImeKey(key({}))).toBe(false);
  });
  it('Enter while composing is', () => {
    expect(isImeKey(key({ isComposing: true }))).toBe(true);
  });
  it('Safari: the Enter that accepts a conversion comes with keyCode 229', () => {
    expect(isImeKey(key({ keyCode: 229 }))).toBe(true);
  });
});
