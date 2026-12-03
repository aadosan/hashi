/**
 * Audio/TTS tag extraction.
 * Parsing follows rslib/src/card_rendering/parser.rs (sound_node, tag_node, options);
 * extraction follows rslib/src/card_rendering/writer.rs (AvExtractor).
 */
import { decodeEntities, stripHtmlForTts } from '../text/html.js';

/**
 * @typedef {{type: 'sound', filename: string}
 *   | {type: 'tts', text: string, lang: string, voices: string[], speed: number}} AvTag
 */

/**
 * Parse whitespace-separated key=value options; values may be double-quoted.
 * @param {string} s
 */
function parseOptions(s) {
  /** @type {Record<string, string>} */
  const opts = {};
  const re = /([^\]\s=]+)=(?:"([^"]*)"|([^\]\s"]*))/g;
  let m;
  while ((m = re.exec(s))) opts[m[1]] = m[2] ?? m[3] ?? '';
  return opts;
}

// [sound:file] | [anki:tts options]content[/anki:tts]
const AV_RE =
  /\[sound:([^\]]+)\]|\[anki:tts((?:\s+[^\]\s=]+=(?:"[^"]*"|[^\]\s"]*))*)\s*\]([\s\S]*?)\[\/anki:tts\]/g;

/**
 * Replace AV tags with numbered play placeholders and return the tags.
 * Placeholders are buttons the card view wires to playback.
 * @param {string} html
 * @param {'q' | 'a'} side
 * @param {string} [blankWord] spoken in place of "[...]" on cloze fronts
 * @returns {{html: string, tags: AvTag[]}}
 */
export function extractAvTags(html, side, blankWord = 'blank') {
  /** @type {AvTag[]} */
  const tags = [];
  const out = html.replace(AV_RE, (_whole, sound, optStr, content) => {
    if (sound !== undefined) {
      tags.push({ type: 'sound', filename: decodeEntities(sound) });
    } else {
      const opts = parseOptions(optStr ?? '');
      if (!opts.lang) return '[anki:tts: lang option not set]';
      const speed = Number.parseFloat(opts.speed);
      tags.push({
        type: 'tts',
        text: stripHtmlForTts(content).replace(/\[\.\.\.\]/g, opts.cloze_blank ?? blankWord),
        lang: opts.lang,
        voices: opts.voices ? opts.voices.split(',') : [],
        speed: Number.isFinite(speed) ? speed : 1,
      });
    }
    const idx = tags.length - 1;
    return `<button type="button" class="replay-button" data-av="${side}:${idx}" aria-label="Play">&#9654;</button>`;
  });
  return { html: out, tags };
}

/**
 * Remove AV tags entirely (for plain text uses).
 * @param {string} html
 */
export function stripAvTags(html) {
  return html.replace(AV_RE, '');
}
