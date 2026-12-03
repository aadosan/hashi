import { describe, expect, it } from 'vitest';
import { createSseParser, sseEvent } from '../../../src/core/ai/sse.js';

describe('SSE parser', () => {
  it('splits events across arbitrary chunk boundaries', () => {
    /** @type {string[]} */
    const events = [];
    const p = createSseParser((d) => events.push(d));
    const text = `${sseEvent({ text: 'Hel' })}${sseEvent({ text: 'lo' })}: comment\r\nevent: x\r\ndata: {"done":true}`;
    for (const piece of text.match(/.{1,5}/gs) ?? []) p.push(piece);
    p.end();
    expect(events.map((e) => JSON.parse(e))).toEqual([
      { text: 'Hel' },
      { text: 'lo' },
      { done: true },
    ]);
  });

  it('joins multi-line data', () => {
    /** @type {string[]} */
    const events = [];
    const p = createSseParser((d) => events.push(d));
    p.push('data: a\ndata: b\n\n');
    expect(events).toEqual(['a\nb']);
  });
});
