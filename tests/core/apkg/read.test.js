import { describe, expect, it } from 'vitest';
import { readPackage } from '../../../src/core/apkg/read.js';
import { buildPackage, sampleSpec, getSql } from '../../helpers/apkg-builder.js';

describe.each([
  [1, 'Legacy 1'],
  [2, 'Legacy 2'],
  [3, 'Latest'],
])('readPackage: %s (%s)', (version) => {
  it('reads note types, decks, configs, notes, cards, revlog and media', async () => {
    const bytes = await buildPackage(sampleSpec(), /** @type {1|2|3} */ (version));
    const pkg = await readPackage(bytes, { SQL: await getSql() });
    expect(pkg.version).toBe(version);
    expect(pkg.crt).toBe(1_700_000_000);

    const basic = pkg.noteTypes.find((n) => n.id === 1001);
    expect(basic).toMatchObject({ name: 'Basic', kind: 'normal', stockKind: 1, mtime: 100 });
    expect(basic?.fields.map((f) => f.name)).toEqual(['Front', 'Back']);
    expect(basic?.templates[0]).toEqual({
      name: 'Card 1',
      qfmt: '{{Front}}',
      afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
    });
    expect(pkg.noteTypes.find((n) => n.id === 1002)?.kind).toBe('cloze');

    expect(pkg.decks.find((d) => d.id === 2002)).toMatchObject({
      name: 'Lang::JP',
      configId: 3001,
      filtered: false,
    });
    expect(pkg.decks.find((d) => d.id === 2003)?.filtered).toBe(true);

    const preset = pkg.deckConfigs.find((c) => c.id === 3001);
    expect(preset).toMatchObject({
      newPerDay: 15,
      reviewsPerDay: 150,
      learnSteps: [1, 10],
      relearnSteps: [10],
    });
    expect(preset?.desiredRetention).toBeCloseTo(0.88, 5);

    expect(pkg.notes.find((n) => n.id === 5002)).toMatchObject({
      guid: 'g-rev',
      mid: 1001,
      tags: ['vocab', 'leech'],
      fields: ['neko', 'cat'],
    });
    expect(pkg.cards).toHaveLength(5);
    expect(pkg.cards.find((c) => c.id === 6004)).toMatchObject({
      did: 2003,
      odid: 2001,
      odue: 690,
    });
    expect(pkg.revlog).toHaveLength(4);

    expect(pkg.media.map((m) => m.name).sort()).toEqual(['dog.mp3', 'dog.png']);
    const mp3 = pkg.media.find((m) => m.name === 'dog.mp3');
    expect([...((await pkg.readMedia(/** @type {any} */ (mp3).index)) ?? [])]).toEqual([
      1, 2, 3, 4,
    ]);
  });
});

it('rejects packages from a newer Anki', async () => {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  zip.file('meta', Uint8Array.from([0x08, 0x09])); // version 9
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  await expect(readPackage(bytes, { SQL: await getSql() })).rejects.toThrow(/newer Anki/);
});
