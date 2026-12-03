/**
 * Built-in note types, matching Anki's stock note types.
 * Templates and CSS follow rslib/src/notetype/stock.rs, styling.css and cloze_styling.css.
 */

/** @typedef {import('./types.js').NoteType} NoteType */
/** @typedef {import('./types.js').StockKind} StockKind */

const CSS = `.card {
    font-family: arial;
    font-size: 20px;
    line-height: 1.5;
    text-align: center;
    color: black;
    background-color: white;
}
`;

const CLOZE_CSS = `${CSS}.cloze {
    font-weight: bold;
    color: blue;
}
.nightMode .cloze {
    color: lightblue;
}
`;

/**
 * User-facing card kinds (SPEC §1). Each maps to an Anki stock kind.
 * @type {{key: string, stockKind: StockKind, label: string}[]}
 */
export const CARD_KINDS = [
  { key: 'basic', stockKind: 1, label: 'Basic' },
  { key: 'reversed', stockKind: 2, label: 'Basic + reversed' },
  { key: 'cloze', stockKind: 5, label: 'Cloze' },
  { key: 'typing', stockKind: 4, label: 'Typing' },
];

/**
 * @param {StockKind} stockKind
 * @param {number} id
 * @param {number} updatedAt
 * @returns {NoteType}
 */
export function stockNoteType(stockKind, id, updatedAt) {
  const base = { id, sortField: 0, stockKind, updatedAt };
  switch (stockKind) {
    case 1:
      return {
        ...base,
        name: 'Basic',
        kind: 'normal',
        fields: [{ name: 'Front' }, { name: 'Back' }],
        templates: [
          {
            name: 'Card 1',
            qfmt: '{{Front}}',
            afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}',
          },
        ],
        css: CSS,
      };
    case 2:
      return {
        ...base,
        name: 'Basic (and reversed card)',
        kind: 'normal',
        fields: [{ name: 'Front' }, { name: 'Back' }],
        templates: [
          {
            name: 'Card 1',
            qfmt: '{{Front}}',
            afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}',
          },
          {
            name: 'Card 2',
            qfmt: '{{Back}}',
            afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}',
          },
        ],
        css: CSS,
      };
    case 4:
      return {
        ...base,
        name: 'Basic (type in the answer)',
        kind: 'normal',
        fields: [{ name: 'Front' }, { name: 'Back' }],
        templates: [
          {
            name: 'Card 1',
            qfmt: '{{Front}}\n\n{{type:Back}}',
            afmt: '{{Front}}\n\n<hr id=answer>\n\n{{type:Back}}',
          },
        ],
        css: CSS,
      };
    case 5:
      return {
        ...base,
        name: 'Cloze',
        kind: 'cloze',
        fields: [{ name: 'Text' }, { name: 'Back Extra' }],
        templates: [
          { name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Back Extra}}' },
        ],
        css: CLOZE_CSS,
      };
    default:
      throw new Error(`No built-in note type for stock kind ${stockKind}`);
  }
}

/**
 * Card kind label for a note type; custom note types show their name.
 * @param {NoteType} nt
 */
export function cardKindLabel(nt) {
  const kind = CARD_KINDS.find((k) => k.stockKind === nt.stockKind);
  return kind && nt.name === stockNoteType(kind.stockKind, 0, 0).name ? kind.label : nt.name;
}
