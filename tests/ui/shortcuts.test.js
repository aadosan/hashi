// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SHORTCUTS,
  actionOf,
  keyLabel,
  keyOf,
  resetShortcuts,
  setShortcut,
  shortcutKeys,
  withKey,
} from '../../src/ui/shortcuts.js';

/** @param {string} key @param {KeyboardEventInit} [o] */
const press = (key, o = {}) => new KeyboardEvent('keydown', { key, ...o });

beforeEach(() => resetShortcuts());

describe('shortcuts', () => {
  it('has defaults with no key shared', () => {
    const keys = Object.values(SHORTCUTS);
    expect(new Set(keys).size).toBe(keys.length);
    expect(shortcutKeys()).toEqual(SHORTCUTS);
  });

  it('reads letters regardless of Caps Lock, with Shift as part of the key', () => {
    expect(keyOf(press('r'))).toBe('r');
    expect(keyOf(press('R'))).toBe('r'); // Caps Lock
    expect(keyOf(press('R', { shiftKey: true }))).toBe('Shift+r');
    expect(keyOf(press('@', { shiftKey: true }))).toBe('@');
    expect(keyOf(press('z', { ctrlKey: true }))).toBeNull();
    expect(keyOf(press('Enter'))).toBeNull();
    expect(actionOf(press('R', { shiftKey: true }))).toBe('voiceM');
    expect(actionOf(press(' '))).toBe('showAnswer');
  });

  it('swaps a key taken from another action and keeps it per device', () => {
    expect(setShortcut('ai', 'r')).toBe('voiceF');
    const keys = shortcutKeys();
    expect(keys.ai).toBe('r');
    expect(keys.voiceF).toBe('a');
    expect(actionOf(press('r'))).toBe('ai');
    expect(setShortcut('bury', '')).toBeNull();
    expect(actionOf(press('-'))).toBeNull();
    resetShortcuts();
    expect(shortcutKeys()).toEqual(SHORTCUTS);
  });

  it('labels keys', () => {
    expect(keyLabel(' ', 'Spacja')).toBe('Spacja');
    expect(keyLabel('Shift+r')).toBe('Shift+R');
    expect(keyLabel('x')).toBe('X');
    expect(keyLabel('ArrowLeft')).toBe('ArrowLeft');
    expect(withKey('Ask AI', 'ai')).toBe('Ask AI (A)');
    setShortcut('ai', '');
    expect(withKey('Ask AI', 'ai')).toBe('Ask AI');
  });
});
