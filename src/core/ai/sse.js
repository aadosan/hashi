/**
 * Server-Sent Events, the format of streamed AI answers: Gemini's
 * streamGenerateContent?alt=sse to the Netlify Function, and the function's own
 * stream to the app ("data: <json>" lines, events separated by a blank line).
 * Pure; shared by both sides.
 */

/**
 * Incremental parser: feed text as it arrives, get each event's data.
 * @param {(data: string) => void} onEvent
 */
export function createSseParser(onEvent) {
  let buffer = '';
  /** @type {string[]} */
  let data = [];
  /** @param {string} line */
  function line(line) {
    if (line === '') {
      if (data.length) onEvent(data.join('\n'));
      data = [];
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''));
    }
    // other fields (event:, id:, retry:) and comments (":") are not used
  }
  return {
    /** @param {string} chunk */
    push(chunk) {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = /** @type {string} */ (lines.pop());
      for (const l of lines) line(l);
    },
    /** End of the stream: a last event without its blank line still counts. */
    end() {
      if (buffer) line(buffer);
      buffer = '';
      line('');
    },
  };
}

/** One event of the function's stream. @param {object} payload */
export const sseEvent = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
