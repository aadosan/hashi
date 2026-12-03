// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askChoice, closeGuide, guideOpen, runGuide } from '../../src/ui/components/guide.js';

// jsdom has no layout: every element gets a box, except [data-gone]
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function () {
    const size = this.hasAttribute('data-gone') ? 0 : 40;
    return /** @type {DOMRect} */ ({
      top: 10,
      left: 10,
      bottom: 10 + size,
      right: 10 + size,
      width: size,
      height: size,
    });
  };
  Element.prototype.scrollIntoView = () => {};
  document.body.innerHTML = '<button id="a">A</button><button id="b" data-gone>B</button>';
});
afterEach(() => closeGuide());

const bubble = () => /** @type {HTMLElement} */ (document.querySelector('.guide-card'));
const title = () => bubble().querySelector('.guide-title')?.textContent;
/** @param {string} text */
const button = (text) =>
  /** @type {HTMLButtonElement} */ (
    [...bubble().querySelectorAll('button')].find((b) => b.textContent === text)
  );

describe('guide', () => {
  it('leaves out steps whose element is not on screen and walks the rest', async () => {
    const done = runGuide([
      { title: 'one', body: '' },
      { title: 'two', body: '', target: '#b' },
      { title: 'three', body: '', target: '#a' },
    ]);
    expect(guideOpen()).toBe(true);
    expect(title()).toBe('one');
    expect(bubble().textContent).toContain('1 / 2');
    button('Start').click();
    expect(title()).toBe('three');
    button('Done').click();
    await done;
    expect(guideOpen()).toBe(false);
    expect(document.querySelector('.guide')).toBeNull();
  });

  it('leaves out steps given as false (not on this device)', async () => {
    const done = runGuide([{ title: 'one', body: '' }, false, { title: 'two', body: '' }]);
    expect(bubble().textContent).toContain('1 / 2');
    closeGuide();
    await done;
  });

  it('keeps keys from the screen underneath; arrows and Esc move through it', async () => {
    let screenKeys = 0;
    const onKey = () => screenKeys++;
    document.addEventListener('keydown', onKey);
    const done = runGuide([
      { title: 'one', body: '' },
      { title: 'two', body: '', target: '#a' },
    ]);
    const key = (/** @type {string} */ k, /** @type {Element} */ at = document.body) =>
      at.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    key(' ');
    key('1');
    key(' ', button('Start'));
    expect(screenKeys).toBe(0);
    key('ArrowRight');
    expect(title()).toBe('two');
    key('ArrowLeft');
    expect(title()).toBe('one');
    key('Escape');
    await done;
    expect(guideOpen()).toBe(false);
    key(' ');
    expect(screenKeys).toBe(1);
    document.removeEventListener('keydown', onKey);
  });

  it('asks a question and resolves with the picked option', async () => {
    let screenKeys = 0;
    const onKey = () => screenKeys++;
    document.addEventListener('keydown', onKey);
    const answer = askChoice({
      options: [
        { value: 'en', label: 'English' },
        { value: 'ja', label: '日本語' },
      ],
      current: 'en',
      text: (v) => ({ title: `title ${v}`, body: '', confirm: v === 'ja' ? '続ける' : 'Continue' }),
    });
    expect(guideOpen()).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(screenKeys).toBe(0);
    // picking switches the card's text at once; confirming answers
    /** @type {HTMLElement} */ (document.querySelector('[data-value="ja"]')).click();
    expect(title()).toBe('title ja');
    button('続ける').click();
    expect(await answer).toBe('ja');
    expect(guideOpen()).toBe(false);
    document.removeEventListener('keydown', onKey);
  });
});
